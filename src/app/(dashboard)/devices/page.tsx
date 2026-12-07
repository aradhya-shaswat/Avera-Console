"use client";

import { useDeviceStore, useMetricsStore } from "@/store";
import { deviceManager } from "@/lib/devices/device-manager";
import { MetricRow } from "@/components/metrics/metric-card";
import { formatRelativeTime, formatCelsius } from "@/lib/utils";
import { useEffect, useState } from "react";
import { useSerialConnection } from "@/lib/hooks/useSerialConnection";
import type { SensorHealthStatus } from "@/lib/contracts/device";

type SensorHealth = "healthy" | "error" | "stale" | "waiting" | "disconnected";

function deriveSensorHealth(
  ambientTemp: number | null,
  sensorError: { code: string } | null,
  lastTelemetryAt: number | null,
  isConnected: boolean
): SensorHealth {
  if (!isConnected) return "disconnected";
  if (sensorError) return "error";
  if (lastTelemetryAt === null) return "waiting";
  if (Date.now() - lastTelemetryAt > 15000) return "stale";
  if (ambientTemp !== null) return "healthy";
  return "waiting";
}

function sensorHealthLabel(health: SensorHealth): string {
  switch (health) {
    case "healthy":
      return "HEALTHY";
    case "error":
      return "READ FAILURE";
    case "stale":
      return "STALE";
    case "waiting":
      return "WAITING...";
    case "disconnected":
      return "—";
  }
}

function formatV2SensorHealth(status?: SensorHealthStatus): string {
  switch (status) {
    case "ok":
      return "OK";
    case "error":
      return "ERROR";
    case "recovering":
      return "RECOVERING";
    case "missing":
      return "NOT FOUND";
    default:
      return "—";
  }
}

function SensorHealthBadge({ health, connected }: { health: SensorHealth; connected: boolean }) {
  if (!connected) return null;

  const colorMap: Record<SensorHealth, string> = {
    healthy: "bg-quality-good",
    error: "bg-quality-poor",
    stale: "bg-quality-fair",
    waiting: "bg-muted",
    disconnected: "bg-muted",
  };

  const labelMap: Record<SensorHealth, string> = {
    healthy: "DHT11 OK",
    error: "DHT11 ERROR",
    stale: "STALE",
    waiting: "WAITING",
    disconnected: "",
  };

  return (
    <span className="inline-flex items-center gap-1.5 text-[10px] md:text-xs font-mono tracking-widest uppercase text-muted">
      <span className={`h-2 w-2 rounded-full shrink-0 ${colorMap[health]}`} />
      {labelMap[health]}
    </span>
  );
}

export default function DevicesPage() {
  const {
    deviceState,
    deviceInfo,
    deviceDiagnostics,
    deviceConfig,
    bleReconnectNotice,
    setDeviceState,
    setDeviceInfo,
  } = useDeviceStore();
  const { liveSteps, liveActivityLevel, liveFingerDetected, liveSkinTemp } = useMetricsStore();
  const { diagnostics, connect: connectSerial } = useSerialConnection();

  const [wifiHost, setWifiHost] = useState("avera-v2.local");
  const [wifiSsidInput, setWifiSsidInput] = useState("");
  const [wifiPassInput, setWifiPassInput] = useState("");
  const [wifiFieldsEditable, setWifiFieldsEditable] = useState(false);
  const [cmdNotice, setCmdNotice] = useState<string | null>(null);
  const [isSendingCmd, setIsSendingCmd] = useState(false);
  const [isBleSupported, setIsBleSupported] = useState(true);

  useEffect(() => {
    setIsBleSupported(
      typeof navigator !== "undefined" &&
        "bluetooth" in navigator &&
        typeof (navigator as unknown as { bluetooth: unknown }).bluetooth === "object"
    );
  }, []);

  useEffect(() => {
    const unsubState = deviceManager.onStateChange(setDeviceState);
    const unsubEvents = deviceManager.addDeviceEventListener((event) => {
      if (event.type === "device_info") {
        setDeviceInfo(event.data);
      }
    });

    if (deviceState.connectionState === "connected" && !deviceInfo) {
      deviceManager.getAdapter()?.getDeviceInfo().then(setDeviceInfo).catch(() => {});
    }

    return () => {
      unsubState();
      unsubEvents();
    };
  }, [setDeviceState, setDeviceInfo, deviceState.connectionState, deviceInfo]);

  useEffect(() => {
    if (deviceConfig?.wifi_ssid && !wifiSsidInput) {
      setWifiSsidInput(deviceConfig.wifi_ssid);
    }
  }, [deviceConfig?.wifi_ssid, wifiSsidInput]);

  const isConnected = deviceState.connectionState === "connected";
  const isConnecting =
    deviceState.connectionState === "connecting" || deviceState.connectionState === "scanning";

  const activeTransport =
    deviceState.transport ??
    (deviceState.isSimulated
      ? "simulator"
      : deviceState.deviceId === "AVERA-UNO-DEV"
      ? "serial"
      : "ble");

  const isUnoDev =
    isConnected &&
    activeTransport === "serial" &&
    (deviceInfo?.id === "AVERA-UNO-DEV" || deviceState.deviceId === "AVERA-UNO-DEV");

  const isPhysicalV2 =
    isConnected && !deviceState.isSimulated && !isUnoDev;

  const sensorHealth = deriveSensorHealth(
    diagnostics.ambientTemp,
    diagnostics.sensorError,
    diagnostics.lastTelemetryAt,
    isUnoDev
  );

  async function handleConnectSimulator() {
    deviceManager.useSimulator();
    await deviceManager.connect();
    await deviceManager.startStreaming();
  }

  async function handleConnectBle() {
    try {
      deviceManager.useBle("AVERA-V2");
      await deviceManager.connect();
      await deviceManager.startStreaming();
    } catch {}
  }

  async function handleConnectWifi() {
    if (!wifiHost.trim()) return;
    try {
      deviceManager.useWifi(wifiHost.trim());
      await deviceManager.connect();
      await deviceManager.startStreaming();
    } catch {}
  }

  async function handleDisconnect() {
    await deviceManager.stopStreaming();
    await deviceManager.disconnect();
    setDeviceInfo(null);
  }

  async function sendDeviceCommand(command: Record<string, unknown>, label: string) {
    setIsSendingCmd(true);
    setCmdNotice(null);
    try {
      await deviceManager.sendCommand(command);
      setCmdNotice(`${label} sent.`);
      setTimeout(() => setCmdNotice(null), 3000);
    } catch (err) {
      setCmdNotice(err instanceof Error ? err.message : "Command failed");
    } finally {
      setIsSendingCmd(false);
    }
  }

  const transportBadge = !isConnected
    ? "DISCONNECTED"
    : activeTransport === "serial"
    ? "USB SERIAL"
    : activeTransport === "wifi"
    ? "WI-FI LAN"
    : activeTransport === "simulator"
    ? "SIMULATOR"
    : "HARDWARE BLE";

  const transportLayerLabel = !isConnected
    ? "—"
    : activeTransport === "serial"
    ? "USB Serial (115200 baud)"
    : activeTransport === "wifi"
    ? "Wi-Fi HTTP + SSE"
    : activeTransport === "simulator"
    ? "Simulator"
    : "Web Bluetooth GATT";

  return (
    <div className="flex flex-col h-full overflow-y-auto select-none pb-28 md:pb-8">
      <div className="flex h-14 md:h-16 px-4 sm:px-6 md:px-8 border-b border-border-subtle shrink-0 items-center justify-between">
        <h1 className="text-2xl sm:text-3xl md:text-4xl font-display font-normal tracking-tight text-foreground">
          Hardware & Adapters
        </h1>
      </div>

      <div className="golden-ratio-grid flex flex-col lg:grid border-b border-border-subtle shrink-0">
        <div className="p-4 sm:p-5 md:p-6 lg:p-8 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-border-subtle">
          <div>
            <div className="flex items-center justify-between mb-4 md:mb-6">
              <span className="text-[11px] md:text-xs font-mono uppercase tracking-[0.2em] text-muted font-medium">
                Active Adapter
              </span>
              <div className="flex items-center gap-2">
                {isUnoDev && <SensorHealthBadge health={sensorHealth} connected={isUnoDev} />}
                <span className="text-[10px] md:text-xs font-mono tracking-widest uppercase px-2.5 py-1 rounded border border-border-subtle text-foreground">
                  {transportBadge}
                </span>
              </div>
            </div>

            <div className="flex items-baseline gap-3 my-2 md:my-4">
              <span className="text-2xl sm:text-3xl md:text-4xl lg:text-5xl font-display font-normal tracking-tight text-foreground truncate">
                {deviceInfo?.name ??
                  (isConnected
                    ? activeTransport === "serial"
                      ? deviceState.deviceId || "AVERA-V2"
                      : "AVERA Synthetic Sensor"
                    : "No Peripheral")}
              </span>
            </div>

            {isUnoDev && (
              <div className="my-4 pt-2">
                <div className="flex items-baseline gap-3">
                  <span className="text-4xl sm:text-5xl md:text-6xl font-numeric font-light tracking-tight text-foreground">
                    {sensorHealth === "error"
                      ? "—"
                      : diagnostics.ambientTemp !== null
                      ? formatCelsius(diagnostics.ambientTemp)
                      : "—"}
                  </span>
                  <span className="text-xs sm:text-sm text-muted font-mono">
                    {sensorHealth === "error"
                      ? "sensor offline"
                      : sensorHealth === "waiting"
                      ? "waiting for telemetry..."
                      : "°C ambient"}
                  </span>
                </div>
              </div>
            )}

            {isPhysicalV2 && (
              <div className="my-4 pt-2">
                <div className="flex items-baseline gap-3">
                  <span className="text-4xl sm:text-5xl md:text-6xl font-numeric font-light tracking-tight text-foreground">
                    {liveSkinTemp !== null ? formatCelsius(liveSkinTemp) : "—"}
                  </span>
                  <span className="text-xs sm:text-sm text-muted font-mono">
                    {liveSkinTemp !== null
                      ? "°C sensor/skin-contact (TMP117)"
                      : "awaiting TMP117 telemetry..."}
                  </span>
                </div>
              </div>
            )}

            <p className="text-xs sm:text-sm text-muted font-mono mb-6 truncate">
              STATUS: {deviceState.connectionState.toUpperCase()}
              {deviceState.lastSyncAt &&
                ` · SYNC ${formatRelativeTime(deviceState.lastSyncAt).toUpperCase()}`}
            </p>
            {deviceState.errorMessage && (
              <p className="text-xs font-mono text-quality-poor mb-4">{deviceState.errorMessage}</p>
            )}
          </div>

          <div className="pt-4 md:pt-6 border-t border-border-subtle w-full mt-4 md:mt-0 space-y-3">
            {!isConnected ? (
              <>
                <div className="flex flex-col sm:flex-row gap-2.5 w-full">
                  <button
                    onClick={handleConnectBle}
                    disabled={isConnecting || !isBleSupported}
                    className="flex-1 min-h-[44px] text-xs font-mono uppercase tracking-wider px-3 py-2.5 rounded bg-foreground text-background hover:opacity-90 transition-opacity disabled:opacity-50 text-center truncate"
                  >
                    {isConnecting && activeTransport === "ble" ? "Pairing..." : "Pair Band (BLE)"}
                  </button>
                  <button
                    onClick={() => connectSerial("auto")}
                    disabled={isConnecting || !diagnostics.isSerialSupported}
                    className="flex-1 min-h-[44px] text-xs font-mono uppercase tracking-wider px-3 py-2.5 rounded border border-border hover:border-foreground transition-colors disabled:opacity-50 text-center truncate"
                  >
                    {isConnecting && activeTransport === "serial" ? "Connecting..." : "Connect USB Serial"}
                  </button>
                  <button
                    onClick={handleConnectSimulator}
                    disabled={isConnecting}
                    className="flex-1 min-h-[44px] text-xs font-mono uppercase tracking-wider px-3 py-2.5 rounded border border-border hover:border-foreground transition-colors disabled:opacity-50 text-center truncate"
                  >
                    Launch Simulator
                  </button>
                </div>

                <div className="flex flex-col sm:flex-row gap-2 pt-1">
                  <input
                    type="text"
                    name="avera_wifi_host"
                    autoComplete="off"
                    value={wifiHost}
                    onChange={(e) => setWifiHost(e.target.value)}
                    placeholder="Device IP or avera-v2.local"
                    className="flex-1 min-h-[40px] px-3 py-2 text-xs font-mono rounded border border-border bg-surface text-foreground focus:outline-none focus:border-foreground"
                  />
                  <button
                    onClick={handleConnectWifi}
                    disabled={isConnecting || !wifiHost.trim()}
                    className="min-h-[40px] text-xs font-mono uppercase tracking-wider px-4 py-2 rounded border border-border hover:border-foreground transition-colors disabled:opacity-50 whitespace-nowrap"
                  >
                    Connect Wi-Fi (LAN)
                  </button>
                </div>
              </>
            ) : (
              <button
                onClick={handleDisconnect}
                className="w-full min-h-[44px] text-xs font-mono uppercase tracking-wider px-5 py-2.5 rounded border border-border hover:border-foreground transition-colors text-foreground text-center"
              >
                Turn Off / Disconnect
              </button>
            )}

            {!isBleSupported && !isConnected && (
              <p className="text-[11px] font-mono text-muted">
                Web Bluetooth is unavailable in this browser. Use Chrome/Edge for BLE, or connect via USB Serial / Wi-Fi LAN.
              </p>
            )}
            {isBleSupported && !isConnected && bleReconnectNotice && (
              <div className="p-3 rounded border border-border-subtle bg-surface-raised/20 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-foreground font-medium">
                    Last Paired BLE · {bleReconnectNotice.deviceId}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      deviceManager.reconnectBle().catch(() => {});
                    }}
                    disabled={isConnecting}
                    className="text-[11px] font-mono uppercase tracking-wider px-2.5 py-1 rounded border border-border hover:border-foreground text-foreground transition-colors disabled:opacity-50"
                  >
                    {bleReconnectNotice.reason === "out-of-range"
                      ? "Retry BLE Reconnect"
                      : "Reconnect BLE"}
                  </button>
                </div>
                <p className="text-[11px] font-mono text-muted leading-relaxed">
                  {bleReconnectNotice.reason === "permission-not-persisted"
                    ? "Browsers drop Web Bluetooth connections on reload and clear tab pairing unless persistent permissions are enabled. Click Reconnect BLE, or enable chrome://flags/#enable-web-bluetooth-new-permissions-backend in Chrome/Edge to reconnect automatically on refresh."
                    : "Automatic BLE reconnect could not reach the band after refresh. Ensure the XIAO ESP32-C3 is powered on and not connected to another tab, then click Retry BLE Reconnect or Pair Band (BLE)."}
                </p>
              </div>
            )}
            {!diagnostics.isSerialSupported && !isConnected && (
              <p className="text-[11px] font-mono text-muted">
                Web Serial is unavailable. Enable in Chrome/Edge or set dom.webserial.enabled in Firefox about:config.
              </p>
            )}
          </div>
        </div>

        <div className="p-4 sm:p-5 md:p-6 lg:p-8 flex flex-col justify-start">
          <div>
            <div className="flex items-center justify-between mb-3 md:mb-4">
              <span className="text-[11px] md:text-xs font-mono uppercase tracking-[0.2em] text-muted font-medium">
                {isUnoDev
                  ? "Development Diagnostics"
                  : isPhysicalV2
                  ? "AVERA V2 Hardware Diagnostics"
                  : isConnected
                  ? "Device Registry"
                  : "Target Specifications"}
              </span>
            </div>

            {isUnoDev ? (
              <div className="space-y-0.5 md:space-y-1">
                <MetricRow label="Device ID" value="AVERA-UNO-DEV" />
                <MetricRow label="Hardware" value="Arduino Uno (Rev3)" />
                <MetricRow
                  label="Firmware"
                  value={deviceInfo?.firmwareVersion ?? "awaiting hello..."}
                />
                <MetricRow label="Transport" value="USB Serial (115200 baud)" />
                <MetricRow
                  label="DHT11 Sensor"
                  value={
                    diagnostics.sensorError
                      ? `READ FAILURE (${diagnostics.sensorError.code})`
                      : sensorHealthLabel(sensorHealth)
                  }
                />
                <MetricRow
                  label="Last Telemetry"
                  value={
                    diagnostics.lastTelemetryAt
                      ? formatRelativeTime(diagnostics.lastTelemetryAt)
                      : "awaiting first packet..."
                  }
                />
                <MetricRow label="Battery Charge" value="N/A (Uno USB)" />
              </div>
            ) : isPhysicalV2 ? (
              <div className="space-y-0.5 md:space-y-1">
                <MetricRow
                  label="Device ID"
                  value={deviceInfo?.id ?? (deviceState.deviceId || "AVERA-V2")}
                />
                <MetricRow
                  label="Hardware"
                  value={deviceInfo?.hardwareVersion ?? deviceDiagnostics?.hardware ?? "XIAO-ESP32C3"}
                />
                <MetricRow
                  label="Firmware / Protocol"
                  value={`v${deviceInfo?.firmwareVersion ?? deviceDiagnostics?.firmwareVersion ?? "0.2.0"} · Proto ${deviceInfo?.protocolVersion ?? deviceDiagnostics?.protocolVersion ?? "2.0"}`}
                />
                <MetricRow label="Transport Layer" value={transportLayerLabel} />
                <MetricRow
                  label="MAX30102 (0x57)"
                  value={formatV2SensorHealth(deviceDiagnostics?.sensors.max30102)}
                />
                <MetricRow
                  label="ADXL345 (0x53)"
                  value={formatV2SensorHealth(deviceDiagnostics?.sensors.adxl345)}
                />
                <MetricRow
                  label="TMP117 (0x48)"
                  value={formatV2SensorHealth(deviceDiagnostics?.sensors.tmp117)}
                />
                <MetricRow
                  label="MAX17048 (0x36)"
                  value={formatV2SensorHealth(deviceDiagnostics?.sensors.max17048)}
                />
                <MetricRow
                  label="Optical Contact"
                  value={
                    liveFingerDetected === null
                      ? "—"
                      : liveFingerDetected
                      ? "DETECTED"
                      : "NO CONTACT"
                  }
                />
                <MetricRow
                  label="Steps / Activity"
                  value={
                    liveSteps !== null
                      ? `${liveSteps.toLocaleString()} (${liveActivityLevel ?? "unknown"})`
                      : "—"
                  }
                />
                <MetricRow
                  label="I²C Errors"
                  value={deviceDiagnostics ? String(deviceDiagnostics.i2cErrors) : "0"}
                />
                <MetricRow
                  label="Battery Charge"
                  value={
                    deviceState.battery ? `${deviceState.battery.percent}%` : "N/A (no fuel gauge)"
                  }
                />
                {deviceDiagnostics?.wifiConnected && (
                  <MetricRow label="Wi-Fi IP" value={deviceDiagnostics.wifiIp || "Connected"} />
                )}
              </div>
            ) : isConnected ? (
              <div className="space-y-1 md:space-y-2">
                <MetricRow
                  label="Peripheral Identifier"
                  value={deviceInfo?.id ?? (deviceState.deviceId || "—")}
                />
                <MetricRow label="Model" value={deviceInfo?.model ?? "AEVRA-SIM-1"} />
                <MetricRow
                  label="Firmware"
                  value={deviceInfo?.firmwareVersion ?? "0.1.0-sim"}
                />
                <MetricRow
                  label="Battery Charge"
                  value={
                    deviceState.battery ? `${deviceState.battery.percent}%` : "—"
                  }
                />
                <MetricRow label="Transport Layer" value={transportLayerLabel} />
              </div>
            ) : (
              <div className="space-y-1 md:space-y-2">
                <MetricRow label="Target Controller" value="Seeed XIAO ESP32-C3" />
                <MetricRow label="I²C Bus Pins" value="SDA GPIO3 · SCL GPIO7" />
                <MetricRow label="Optical Sensor" value="MAX30102 (0x57)" />
                <MetricRow label="Accelerometer" value="ADXL345 (0x53 · 50 Hz)" />
                <MetricRow label="Temperature" value="TMP117 (0x48 · skin-contact)" />
                <MetricRow label="Protocol" value="AVERA v2.0 (BLE + Serial + Wi-Fi)" />
                <MetricRow label="Dev Rig Compat" value="AVERA-UNO-DEV (v1 Serial)" />
              </div>
            )}
          </div>
        </div>
      </div>

      {isPhysicalV2 && (
        <div className="p-4 sm:p-5 md:p-6 lg:p-8 border-b border-border-subtle space-y-4 shrink-0">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <span className="text-[11px] md:text-xs font-mono uppercase tracking-[0.2em] text-muted font-medium block">
                Firmware Configuration & Controls
              </span>
              <p className="text-xs font-mono text-muted mt-1">
                Changes persist to ESP32-C3 NVS across reboots. Wi-Fi remains off unless enabled.
              </p>
            </div>
            {cmdNotice && (
              <span className="text-xs font-mono text-quality-good">{cmdNotice}</span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="p-4 rounded border border-border-subtle space-y-3">
              <span className="text-[11px] font-mono uppercase tracking-wider text-muted block">
                Sampling & Streaming
              </span>
              <div className="flex flex-wrap gap-2">
                {[25, 50, 100].map((hz) => (
                  <button
                    key={hz}
                    disabled={isSendingCmd}
                    onClick={() =>
                      sendDeviceCommand(
                        { cmd: "set_config", ppg_hz: hz, accel_hz: hz },
                        `Rate ${hz} Hz`
                      )
                    }
                    className={`px-3 py-1.5 text-xs font-mono rounded border transition-colors ${
                      deviceConfig?.ppg_hz === hz
                        ? "bg-foreground text-background border-foreground"
                        : "border-border-subtle hover:border-foreground"
                    }`}
                  >
                    {hz} Hz
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  disabled={isSendingCmd}
                  onClick={() =>
                    sendDeviceCommand(
                      {
                        cmd: "set_config",
                        serial_raw: !(deviceConfig?.serial_raw ?? false),
                      },
                      "Serial waveform toggle"
                    )
                  }
                  className="px-3 py-1.5 text-xs font-mono rounded border border-border-subtle hover:border-foreground"
                >
                  Serial Raw: {deviceConfig?.serial_raw ? "ON" : "OFF"}
                </button>
                <button
                  disabled={isSendingCmd}
                  onClick={() => sendDeviceCommand({ cmd: "reinit_sensors" }, "Sensor re-init")}
                  className="px-3 py-1.5 text-xs font-mono rounded border border-border-subtle hover:border-foreground"
                >
                  Re-init Sensors
                </button>
                <button
                  disabled={isSendingCmd}
                  onClick={() => sendDeviceCommand({ cmd: "reset_steps" }, "Step counter reset")}
                  className="px-3 py-1.5 text-xs font-mono rounded border border-border-subtle hover:border-foreground"
                >
                  Reset Steps
                </button>
              </div>
            </div>

            <div className="p-4 rounded border border-border-subtle space-y-2.5 md:col-span-1 lg:col-span-2">
              <span className="text-[11px] font-mono uppercase tracking-wider text-muted block">
                Optional Wi-Fi Provisioning (NVS)
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  name="avera_wifi_ssid_provision"
                  autoComplete="off"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  readOnly={!wifiFieldsEditable}
                  onFocus={() => setWifiFieldsEditable(true)}
                  value={wifiSsidInput}
                  onChange={(e) => setWifiSsidInput(e.target.value)}
                  placeholder="Wi-Fi SSID"
                  className="px-3 py-2 text-xs font-mono rounded border border-border bg-surface text-foreground focus:outline-none focus:border-foreground"
                />
                <input
                  type="password"
                  name="avera_wifi_psk_provision"
                  autoComplete="new-password"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  readOnly={!wifiFieldsEditable}
                  onFocus={() => setWifiFieldsEditable(true)}
                  value={wifiPassInput}
                  onChange={(e) => setWifiPassInput(e.target.value)}
                  placeholder="Wi-Fi Password"
                  className="px-3 py-2 text-xs font-mono rounded border border-border bg-surface text-foreground focus:outline-none focus:border-foreground"
                />
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  disabled={isSendingCmd || !wifiSsidInput.trim()}
                  onClick={() =>
                    sendDeviceCommand(
                      {
                        cmd: "set_wifi",
                        enabled: true,
                        ssid: wifiSsidInput.trim(),
                        pass: wifiPassInput,
                      },
                      "Wi-Fi credentials"
                    )
                  }
                  className="px-3 py-1.5 text-xs font-mono uppercase tracking-wider rounded bg-foreground text-background disabled:opacity-50"
                >
                  Save & Enable Wi-Fi
                </button>
                <button
                  disabled={isSendingCmd}
                  onClick={() => sendDeviceCommand({ cmd: "wifi_disconnect" }, "Wi-Fi disable")}
                  className="px-3 py-1.5 text-xs font-mono uppercase tracking-wider rounded border border-border-subtle hover:border-foreground"
                >
                  Disable Wi-Fi
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
