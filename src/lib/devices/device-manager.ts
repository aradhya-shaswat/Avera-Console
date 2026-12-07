import type { DeviceAdapter, DeviceEventHandler } from "./adapter";
import type { DeviceState } from "@/lib/contracts/device";
import { SimulatorAdapter } from "./simulator-adapter";
import {
  WebBluetoothAdapter,
  findMatchingPermittedBleDevice,
  type NavigatorWithBluetooth,
} from "./ble-adapter";
import { WebSerialAdapter, type SerialPort } from "./serial-adapter";
import { WifiAdapter } from "./wifi-adapter";
import { useMetricsStore, useDeviceStore } from "@/store";
import { computeRmssd } from "@/lib/analytics/hrv";
import { telemetryFlusher } from "@/lib/persistence/telemetry-flusher";

type StateChangeHandler = (state: DeviceState) => void;

class DeviceManager {
  private adapter: DeviceAdapter | null = null;
  private stateHandlers: Set<StateChangeHandler> = new Set();
  private eventHandlers: Set<DeviceEventHandler> = new Set();
  private adapterUnsubscribe: (() => void) | null = null;

  private state: DeviceState = {
    deviceId: "",
    connectionState: "disconnected",
    battery: null,
    lastSyncAt: null,
    isSimulated: false,
    errorMessage: null,
    transport: null,
  };

  useSimulator(): void {
    const sim = new SimulatorAdapter();
    this.setAdapter(sim);
  }

  useBle(deviceId: string = "AVERA-V2"): void {
    const ble = new WebBluetoothAdapter(deviceId);
    this.setAdapter(ble);
  }

  useSerial(deviceId: string = "AVERA-UNO-DEV", port?: SerialPort): void {
    const serial = new WebSerialAdapter(deviceId, port);
    this.setAdapter(serial);
  }

  useWifi(host: string, deviceId: string = "AVERA-V2-WIFI"): void {
    const wifi = new WifiAdapter(host, deviceId);
    this.setAdapter(wifi);
  }

  async sendCommand(command: Record<string, unknown>): Promise<void> {
    if (!this.adapter) {
      throw new Error("No device adapter active.");
    }
    if (!this.adapter.sendCommand) {
      throw new Error("Current transport does not support runtime commands.");
    }
    await this.adapter.sendCommand(command);
  }

  setAdapter(adapter: DeviceAdapter): void {
    if (this.adapter) {
      this.adapter.disconnect().catch(() => {});
    }
    if (this.adapterUnsubscribe) {
      this.adapterUnsubscribe();
    }

    this.adapter = adapter;
    const transport = adapter.transport ?? (adapter.isSimulated ? "simulator" : "ble");
    useMetricsStore.getState().clear();
    useDeviceStore.getState().setDeviceInfo(null);
    useDeviceStore.getState().setDeviceDiagnostics(null);
    useDeviceStore.getState().setDeviceConfig(null);
    useDeviceStore.getState().setStreaming(false);

    this.updateState({
      deviceId: adapter.deviceId,
      isSimulated: adapter.isSimulated,
      transport,
      connectionState: "disconnected",
      battery: null,
      errorMessage: null,
    });

    this.adapterUnsubscribe = adapter.addEventListener((event) => {
      const deviceStore = useDeviceStore.getState();

      if (event.type === "connection_state") {
        this.updateState({ connectionState: event.data });
        if (event.data === "connected") {
          deviceStore.setBleReconnectNotice(null);
        } else {
          deviceStore.setStreaming(false);
          if (event.data === "disconnected") {
            useMetricsStore.getState().clear();
          }
        }
      } else if (event.type === "battery") {
        this.updateState({ battery: event.data });
      } else if (event.type === "device_info") {
        deviceStore.setDeviceInfo(event.data);
        if (event.data.id) {
          telemetryFlusher.setDeviceId(event.data.id);
          if (event.data.id !== this.state.deviceId) {
            this.updateState({ deviceId: event.data.id });
          }
          if (
            typeof localStorage !== "undefined" &&
            !this.state.isSimulated &&
            this.state.transport !== "simulator"
          ) {
            localStorage.setItem("avera_last_hw_device_id", event.data.id);
            if (localStorage.getItem("avera_last_transport")) {
              localStorage.setItem("avera_last_device_id", event.data.id);
            }
          }
        }
      } else if (event.type === "device_status") {
        deviceStore.setDeviceDiagnostics(event.data);
        const metrics = useMetricsStore.getState();
        const originSource =
          this.state.isSimulated || this.state.transport === "simulator"
            ? "simulator"
            : this.state.transport === "serial"
            ? "usb_serial"
            : this.state.transport === "wifi"
            ? "wifi"
            : "ble";
        metrics.setLiveSteps(event.data.stepCount, {
          source: originSource,
          timestamp: Date.now(),
          deviceId: this.state.deviceId || undefined,
        });
        metrics.setLiveActivityLevel(event.data.activityLevel);
        metrics.setLiveFingerDetected(event.data.fingerDetected);
      } else if (event.type === "device_config") {
        deviceStore.setDeviceConfig(event.data);
      } else if (event.type === "error") {
        this.updateState({ errorMessage: event.data.message });
      }

      const metrics = useMetricsStore.getState();
      if (event.type === "heart_rate") {
        metrics.addHeartRate(event.data);
        if (event.data.quality) {
          metrics.setLiveSignalQuality(event.data.quality);
        }
        metrics.setLiveFingerDetected(true);
      } else if (event.type === "heart_rate_invalid") {
        metrics.setLiveHr(null, event.data.confidence ?? null, {
          source: this.state.isSimulated ? "simulator" : undefined,
        });
        metrics.setLiveSignalQuality(event.data.quality);
        metrics.setLiveFingerDetected(event.data.fingerDetected);
      } else if (event.type === "pulse_interval") {
        metrics.addPulseInterval(event.data);
        const intervals = [...metrics.recentPulseIntervals, event.data].slice(-30);
        if (intervals.length >= 5) {
          const rmssd = computeRmssd(intervals.map((i) => i.intervalMs));
          if (rmssd !== null) {
            metrics.setLivePrv(Math.round(rmssd), {
              source: event.data.source,
              timestamp: event.data.timestamp,
              deviceId: event.data.deviceId,
            });
          }
        }
      } else if (event.type === "spo2") {
        metrics.setLiveSpO2(event.data.percent, event.data.confidence ?? null, {
          source: event.data.source,
          timestamp: event.data.timestamp,
          deviceId: event.data.deviceId,
        });
      } else if (event.type === "spo2_invalid") {
        metrics.setLiveSpO2(null, event.data.confidence ?? null);
      } else if (event.type === "skin_temperature") {
        metrics.setLiveSkinTemp(event.data.celsius, {
          source: event.data.source,
          timestamp: event.data.timestamp,
          deviceId: event.data.deviceId,
        });
      } else if (event.type === "skin_temperature_invalid") {
        metrics.setLiveSkinTemp(null);
      } else if (event.type === "ambient_temperature") {
        metrics.setLiveAmbientTemp(event.data.celsius, {
          timestamp: event.data.timestamp,
          deviceId: event.data.deviceId,
        });
        metrics.setSensorError(null);
      } else if (event.type === "sensor_error") {
        metrics.setLiveAmbientTemp(null);
        metrics.setSensorError(event.data);
      } else if (event.type === "imu_sample") {
        const mag = Math.sqrt(
          event.data.accelX * event.data.accelX +
            event.data.accelY * event.data.accelY +
            event.data.accelZ * event.data.accelZ
        );
        const isMoving = Math.abs(mag - 0.98) > 0.2;
        metrics.setLiveMotionStatus(isMoving ? "Active" : "Still", {
          source: event.data.source,
          timestamp: event.data.timestamp,
          deviceId: event.data.deviceId,
        });
      }

      telemetryFlusher.ingest(event);

      for (const handler of this.eventHandlers) {
        try {
          handler(event);
        } catch {
          // Prevent failing subscriber from breaking the event loop
        }
      }
    });
  }

  async connect(): Promise<void> {
    if (!this.adapter) {
      this.useSimulator();
    }
    this.updateState({ connectionState: "connecting", errorMessage: null });
    await this.adapter!.connect();
    try {
      const info = await this.adapter!.getDeviceInfo();
      useDeviceStore.getState().setDeviceInfo(info);
      if (info.id && info.id !== this.state.deviceId) {
        this.updateState({ deviceId: info.id });
      }
    } catch {}
    if (typeof localStorage !== "undefined") {
      const transport = this.state.transport ?? (this.state.isSimulated ? "simulator" : "ble");
      localStorage.setItem("avera_last_transport", transport);
      const resolvedId = this.adapter?.deviceId || this.state.deviceId;
      if (resolvedId) {
        localStorage.setItem("avera_last_device_id", resolvedId);
        if (!this.state.isSimulated && transport !== "simulator") {
          localStorage.setItem("avera_last_hw_device_id", resolvedId);
        }
      }
      if (this.adapter instanceof WebBluetoothAdapter) {
        const btId = this.adapter.getBluetoothDeviceId();
        if (btId) {
          localStorage.setItem("avera_last_ble_id", btId);
        }
      }
    }
  }

  async disconnect(): Promise<void> {
    this.hasAttemptedAutoReconnect = false;
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem("avera_last_transport");
      localStorage.removeItem("avera_last_device_id");
      localStorage.removeItem("avera_last_ble_id");
    }
    useDeviceStore.getState().setBleReconnectNotice(null);
    if (!this.adapter) return;
    await telemetryFlusher.stop().catch(() => {});
    await this.adapter.disconnect();
    useMetricsStore.getState().clear();
    useDeviceStore.getState().setStreaming(false);
    useDeviceStore.getState().setDeviceInfo(null);
    useDeviceStore.getState().setDeviceDiagnostics(null);
    useDeviceStore.getState().setDeviceConfig(null);
  }

  private isReconnecting = false;
  private hasAttemptedAutoReconnect = false;

  async reconnectBle(): Promise<boolean> {
    const notice = useDeviceStore.getState().bleReconnectNotice;
    if (notice?.reason === "out-of-range") {
      const autoOk = await this.autoReconnect(true);
      if (autoOk) return true;
    }

    const preferredName =
      notice?.deviceId ||
      (typeof localStorage !== "undefined"
        ? localStorage.getItem("avera_last_device_id")
        : null) ||
      "AVERA-V2";

    try {
      this.useBle(preferredName);
      await this.connect();
      await this.startStreaming();
      return true;
    } catch {
      return false;
    }
  }

  async autoReconnect(force: boolean = false): Promise<boolean> {
    if (typeof localStorage === "undefined") return false;
    if (this.state.connectionState === "connected") return true;
    if (this.isReconnecting) return false;
    if (this.hasAttemptedAutoReconnect && !force) return false;

    this.hasAttemptedAutoReconnect = true;
    this.isReconnecting = true;
    try {
      const lastTransport = localStorage.getItem("avera_last_transport");
      const lastDeviceId = localStorage.getItem("avera_last_device_id") ?? "AVERA-UNO-DEV";
      if (lastTransport === "serial") {
        const nav =
          typeof navigator !== "undefined"
            ? (navigator as unknown as { serial?: { getPorts: () => Promise<SerialPort[]> } })
            : null;
        if (nav?.serial) {
          const ports = await nav.serial.getPorts();
          if (ports.length > 0) {
            const port = ports[0];
            for (let attempt = 1; attempt <= 3; attempt++) {
              try {
                this.useSerial(lastDeviceId, port);
                await this.connect();
                await this.startStreaming();
                return true;
              } catch (err) {
                if (attempt < 3) {
                  await new Promise((r) => setTimeout(r, attempt * 300));
                } else {
                  throw err;
                }
              }
            }
          }
        }
      } else if (lastTransport === "ble") {
        const nav =
          typeof navigator !== "undefined"
            ? (navigator as unknown as NavigatorWithBluetooth)
            : null;
        const lastBleId = localStorage.getItem("avera_last_ble_id") ?? undefined;
        const preferredName = localStorage.getItem("avera_last_device_id") ?? "AVERA-V2";

        if (!nav?.bluetooth?.getDevices) {
          useDeviceStore.getState().setBleReconnectNotice({
            deviceId: preferredName,
            reason: "permission-not-persisted",
          });
          return false;
        }

        const permittedDevices = await nav.bluetooth.getDevices();
        const matched = findMatchingPermittedBleDevice(
          permittedDevices,
          lastBleId,
          preferredName
        );
        if (!matched) {
          useDeviceStore.getState().setBleReconnectNotice({
            deviceId: preferredName,
            reason: "permission-not-persisted",
          });
          return false;
        }

        const ble = new WebBluetoothAdapter(preferredName);
        this.setAdapter(ble);
        const restored = await ble.reconnectPermitted({
          preferredBtId: lastBleId,
          preferredName,
        });
        if (!restored) {
          useDeviceStore.getState().setBleReconnectNotice({
            deviceId: preferredName,
            reason: "out-of-range",
          });
          return false;
        }

        try {
          const info = await ble.getDeviceInfo();
          useDeviceStore.getState().setDeviceInfo(info);
          if (info.id && info.id !== this.state.deviceId) {
            this.updateState({ deviceId: info.id });
          }
        } catch {}

        await this.startStreaming();
        localStorage.setItem("avera_last_transport", "ble");
        if (this.state.deviceId) {
          localStorage.setItem("avera_last_device_id", this.state.deviceId);
        }
        const btId = ble.getBluetoothDeviceId();
        if (btId) {
          localStorage.setItem("avera_last_ble_id", btId);
        }
        useDeviceStore.getState().setBleReconnectNotice(null);
        return true;
      } else if (lastTransport === "simulator") {
        this.useSimulator();
        await this.connect();
        await this.startStreaming();
        return true;
      }
      return false;
    } catch {
      if (localStorage.getItem("avera_last_transport") === "ble") {
        useDeviceStore.getState().setBleReconnectNotice({
          deviceId: localStorage.getItem("avera_last_device_id") ?? "AVERA-V2",
          reason: "out-of-range",
        });
      } else {
        localStorage.removeItem("avera_last_transport");
      }
      return false;
    } finally {
      this.isReconnecting = false;
    }
  }

  async startStreaming(): Promise<void> {
    if (!this.adapter) {
      this.useSimulator();
    }
    telemetryFlusher.start(this.adapter?.deviceId || "AVERA-V2");
    await this.adapter!.startStreaming();
    useDeviceStore.getState().setStreaming(true);
  }

  async stopStreaming(): Promise<void> {
    if (!this.adapter) return;
    await telemetryFlusher.stop().catch(() => {});
    await this.adapter.stopStreaming();
    useMetricsStore.getState().clear();
    useDeviceStore.getState().setStreaming(false);
  }

  getAdapter(): DeviceAdapter | null {
    return this.adapter;
  }

  getState(): DeviceState {
    return this.state;
  }

  onStateChange(handler: StateChangeHandler): () => void {
    this.stateHandlers.add(handler);
    return () => this.stateHandlers.delete(handler);
  }

  addDeviceEventListener(handler: DeviceEventHandler): () => void {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  private updateState(partial: Partial<DeviceState>): void {
    this.state = { ...this.state, ...partial };
    this.state.lastSyncAt =
      partial.connectionState === "connected" ? Date.now() : this.state.lastSyncAt;

    useDeviceStore.getState().setDeviceState(this.state);

    for (const handler of this.stateHandlers) {
      try {
        handler(this.state);
      } catch {
        // Prevent failing subscriber from breaking loop
      }
    }
  }
}

export const deviceManager = new DeviceManager();
