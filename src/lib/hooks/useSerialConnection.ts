import { useState, useCallback, useRef, useEffect } from "react";
import { deviceManager } from "@/lib/devices/device-manager";
import { useDeviceStore, useMetricsStore } from "@/store";
import type { DeviceInfo } from "@/lib/contracts/device";
import type { SensorErrorData } from "@/lib/devices/types";

export type SerialConnectionStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "disconnecting"
  | "error"
  | "unsupported";

export interface SerialDiagnostics {
  status: SerialConnectionStatus;
  error: string | null;
  deviceInfo: DeviceInfo | null;
  ambientTemp: number | null;
  sensorError: SensorErrorData | null;
  lastTelemetryAt: number | null;
  isSerialSupported: boolean;
}

function isWebSerialSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    "serial" in navigator &&
    typeof (navigator as unknown as { serial: unknown }).serial === "object"
  );
}

export function useSerialConnection() {
  const { deviceState, deviceInfo, setDeviceState, setDeviceInfo } = useDeviceStore();
  const { liveAmbientTemp, sensorError } = useMetricsStore();

  const isCurrentSerial =
    deviceState.transport === "serial" ||
    (deviceState.connectionState === "connected" &&
      !deviceState.isSimulated &&
      (deviceState.deviceId === "AVERA-UNO-DEV" || deviceState.deviceId.startsWith("AVERA-V2")));

  const [status, setStatus] = useState<SerialConnectionStatus>(() => {
    if (!isWebSerialSupported()) return "unsupported";
    if (isCurrentSerial) {
      if (deviceState.connectionState === "connected") return "connected";
      if (deviceState.connectionState === "connecting") return "connecting";
      if (deviceState.connectionState === "error") return "error";
    }
    if (typeof localStorage !== "undefined" && localStorage.getItem("avera_last_transport") === "serial") {
      return "connecting";
    }
    return "idle";
  });

  const [error, setError] = useState<string | null>(deviceState.errorMessage ?? null);
  const [lastTelemetryAt, setLastTelemetryAt] = useState<number | null>(deviceState.lastSyncAt ?? null);
  const autoReconnectAttempted = useRef(false);

  useEffect(() => {
    if (deviceState.connectionState === "disconnected" && !autoReconnectAttempted.current) {
      autoReconnectAttempted.current = true;
      deviceManager.autoReconnect().catch(() => {});
    }
  }, [deviceState.connectionState]);

  useEffect(() => {
    const unsubState = deviceManager.onStateChange((state) => {
      setDeviceState(state);
      const isSerialNow =
        state.transport === "serial" ||
        (state.connectionState === "connected" &&
          !state.isSimulated &&
          (state.deviceId === "AVERA-UNO-DEV" || state.deviceId.startsWith("AVERA-V2")));

      if (!isSerialNow) {
        if (state.connectionState === "disconnected") {
          setStatus(isWebSerialSupported() ? "idle" : "unsupported");
          setLastTelemetryAt(null);
        }
        return;
      }

      if (state.connectionState === "connected") {
        setStatus("connected");
        setError(null);
        deviceManager
          .getAdapter()
          ?.getDeviceInfo()
          .then((info) => setDeviceInfo(info))
          .catch(() => {});
      } else if (state.connectionState === "connecting" || state.connectionState === "scanning") {
        setStatus("connecting");
      } else if (state.connectionState === "disconnected") {
        setStatus("idle");
        setLastTelemetryAt(null);
      } else if (state.connectionState === "error") {
        setStatus("error");
      }

      if (state.errorMessage) {
        setError(state.errorMessage);
      }
    });

    const unsubEvents = deviceManager.addDeviceEventListener((event) => {
      if (
        event.type === "ambient_temperature" ||
        event.type === "heart_rate" ||
        event.type === "skin_temperature" ||
        event.type === "imu_sample"
      ) {
        setLastTelemetryAt(event.data.timestamp);
      } else if (event.type === "device_info") {
        setDeviceInfo(event.data);
      }
    });

    return () => {
      unsubState();
      unsubEvents();
    };
  }, [setDeviceState, setDeviceInfo]);

  const connect = useCallback(async (targetDeviceId: string = "auto") => {
    if (!isWebSerialSupported()) {
      setStatus("unsupported");
      setError("Web Serial API is not supported in this browser or context.");
      return;
    }

    try {
      setStatus("connecting");
      setError(null);
      setLastTelemetryAt(null);

      deviceManager.useSerial(targetDeviceId);
      await deviceManager.connect();
      await deviceManager.startStreaming();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Serial connection failed.";

      if (
        message.includes("No port selected") ||
        message.includes("cancelled") ||
        message.includes("canceled") ||
        message.includes("user") ||
        message.includes("AbortError")
      ) {
        setStatus("idle");
        setError(null);
      } else {
        setStatus("error");
        setError(message);
      }
    }
  }, []);

  const disconnect = useCallback(async () => {
    try {
      setStatus("disconnecting");
      await deviceManager.stopStreaming();
      await deviceManager.disconnect();
    } catch {
    } finally {
      setStatus("idle");
      setLastTelemetryAt(null);
      setError(null);
    }
  }, []);

  const isConnected = status === "connected" || (deviceState.connectionState === "connected" && isCurrentSerial);

  const diagnostics: SerialDiagnostics = {
    status: isConnected ? "connected" : status,
    error,
    deviceInfo,
    ambientTemp: isConnected ? liveAmbientTemp : null,
    sensorError: isConnected ? sensorError : null,
    lastTelemetryAt,
    isSerialSupported: isWebSerialSupported(),
  };

  return { diagnostics, connect, disconnect };
}
