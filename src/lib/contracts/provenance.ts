import type { DataSource, SignalQuality } from "./measurement";
import type { DeviceInfo, DeviceState } from "./device";

export type TelemetryOrigin = DataSource | "derived" | "none";

export type ProvenanceStatus =
  | "live_hardware"
  | "historical_hardware"
  | "derived"
  | "simulated"
  | "stale"
  | "invalid"
  | "unavailable";

export interface MetricProvenance<T = number | string> {
  value: T | null;
  unit: string | null;
  source: TelemetryOrigin;
  deviceId: string | null;
  timestamp: number | null;
  status: ProvenanceStatus;
  isValid: boolean;
  isStale: boolean;
  isDerived: boolean;
  isSimulated: boolean;
  reason?: string;
}

export const DEFAULT_LIVE_STALE_MS = 15_000;
export const SLOW_SENSOR_STALE_MS = 30_000;

export const CLOUD_SYNC_ALLOWED_SOURCES = [
  "ble",
  "usb_serial",
  "wifi",
  "manual",
  "imported",
] as const;

export const SIMULATOR_DEVICE_IDS = new Set([
  "sim-aevra-001",
  "aevra-sim-1",
  "simulator",
]);

export function normalizeDataSource(source: unknown): string {
  return typeof source === "string" ? source.trim().toLowerCase() : "";
}

export function isSimulatorAdapterDeviceId(deviceId: unknown): boolean {
  if (typeof deviceId !== "string") return false;
  const normalized = deviceId.trim().toLowerCase();
  if (!normalized) return false;
  return SIMULATOR_DEVICE_IDS.has(normalized) || normalized.startsWith("sim-");
}

export function detectSimulatorOrigin(
  record: Record<string, unknown> | null | undefined
): { isSimulator: boolean; reasons: string[] } {
  if (!record || typeof record !== "object") {
    return { isSimulator: false, reasons: [] };
  }

  const reasons: string[] = [];

  if (normalizeDataSource(record.source) === "simulator") {
    reasons.push("source:simulator");
  }
  if (normalizeDataSource(record.origin) === "simulator") {
    reasons.push("origin:simulator");
  }
  if (normalizeDataSource(record.transport) === "simulator") {
    reasons.push("transport:simulator");
  }
  if (
    record.isSimulated === true ||
    record.is_simulated === true ||
    record.simulated === true
  ) {
    reasons.push("flag:isSimulated");
  }
  if (
    isSimulatorAdapterDeviceId(record.deviceId) ||
    isSimulatorAdapterDeviceId(record.device_id)
  ) {
    reasons.push("deviceId:simulator_adapter");
  }

  return {
    isSimulator: reasons.length > 0,
    reasons,
  };
}

export function isSimulatorOrigin(
  record: Record<string, unknown> | null | undefined
): boolean {
  return detectSimulatorOrigin(record).isSimulator;
}

export function isHardwareDataSource(source: TelemetryOrigin | string | undefined | null): boolean {
  const normalized = normalizeDataSource(source);
  return (CLOUD_SYNC_ALLOWED_SOURCES as readonly string[]).includes(normalized);
}

function isFiniteIfNumber(value: unknown): boolean {
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  return value !== null && value !== undefined;
}

export function resolveLiveMetric<T = number | string>(params: {
  value: T | null | undefined;
  unit: string | null;
  source: TelemetryOrigin;
  deviceId: string | null;
  timestamp: number | null;
  isStreaming: boolean;
  isExplicitlyInvalid?: boolean;
  signalQuality?: SignalQuality | null;
  staleAfterMs?: number;
  now?: number;
  isDerived?: boolean;
  reason?: string;
}): MetricProvenance<T> {
  const {
    value,
    unit,
    source,
    deviceId,
    timestamp,
    isStreaming,
    isExplicitlyInvalid = false,
    signalQuality,
    staleAfterMs = DEFAULT_LIVE_STALE_MS,
    now = Date.now(),
    isDerived = false,
    reason,
  } = params;

  const isSimulated = source === "simulator";

  if (isExplicitlyInvalid || signalQuality === "invalid") {
    return {
      value: null,
      unit,
      source,
      deviceId,
      timestamp,
      status: "invalid",
      isValid: false,
      isStale: false,
      isDerived,
      isSimulated,
      reason: reason ?? "Invalid sensor reading",
    };
  }

  if (!isStreaming) {
    return {
      value: null,
      unit,
      source: "none",
      deviceId,
      timestamp: null,
      status: "unavailable",
      isValid: false,
      isStale: false,
      isDerived,
      isSimulated: false,
      reason: reason ?? "Device not streaming",
    };
  }

  if (!isFiniteIfNumber(value) || value === null || value === undefined) {
    return {
      value: null,
      unit,
      source,
      deviceId,
      timestamp,
      status: "unavailable",
      isValid: false,
      isStale: false,
      isDerived,
      isSimulated,
      reason: reason ?? "Measurement unavailable",
    };
  }

  if (timestamp === null || !Number.isFinite(timestamp) || timestamp <= 0) {
    return {
      value: null,
      unit,
      source,
      deviceId,
      timestamp: null,
      status: "unavailable",
      isValid: false,
      isStale: false,
      isDerived,
      isSimulated,
      reason: "Missing measurement timestamp",
    };
  }

  if (now - timestamp > staleAfterMs) {
    return {
      value: value as T,
      unit,
      source,
      deviceId,
      timestamp,
      status: "stale",
      isValid: false,
      isStale: true,
      isDerived,
      isSimulated,
      reason: "Measurement exceeded live freshness window",
    };
  }

  return {
    value: value as T,
    unit,
    source,
    deviceId,
    timestamp,
    status: isSimulated ? "simulated" : isDerived ? "derived" : "live_hardware",
    isValid: true,
    isStale: false,
    isDerived,
    isSimulated,
  };
}

export function resolveHistoricalMetric<T = number | string>(params: {
  value: T | null | undefined;
  unit: string | null;
  source: TelemetryOrigin;
  deviceId: string | null;
  timestamp: number | null;
  isDerived?: boolean;
  staleAfterMs?: number;
  now?: number;
  reason?: string;
}): MetricProvenance<T> {
  const {
    value,
    unit,
    source,
    deviceId,
    timestamp,
    isDerived = false,
    staleAfterMs,
    now = Date.now(),
    reason,
  } = params;

  const isSimulated = source === "simulator";

  if (!isFiniteIfNumber(value) || value === null || value === undefined) {
    return {
      value: null,
      unit,
      source,
      deviceId,
      timestamp,
      status: "unavailable",
      isValid: false,
      isStale: false,
      isDerived,
      isSimulated,
      reason: reason ?? "No recorded value",
    };
  }

  if (
    staleAfterMs !== undefined &&
    (timestamp === null || !Number.isFinite(timestamp) || now - timestamp > staleAfterMs)
  ) {
    return {
      value: value as T,
      unit,
      source,
      deviceId,
      timestamp,
      status: "stale",
      isValid: false,
      isStale: true,
      isDerived,
      isSimulated,
      reason: "Recorded measurement is stale",
    };
  }

  return {
    value: value as T,
    unit,
    source,
    deviceId,
    timestamp,
    status: isSimulated
      ? "simulated"
      : isDerived
      ? "derived"
      : "historical_hardware",
    isValid: true,
    isStale: false,
    isDerived,
    isSimulated,
  };
}

export interface SourceScope {
  isSimulatorActive: boolean;
  isHardwareConnected: boolean;
  activeDeviceId: string | null;
  includeSimulator: boolean;
}

export function resolveSourceScope(params: {
  deviceState: DeviceState;
  deviceInfo: DeviceInfo | null;
  isStreaming: boolean;
}): SourceScope {
  const { deviceState, deviceInfo, isStreaming } = params;
  const connected = deviceState.connectionState === "connected" || isStreaming;
  const isSimulatorActive =
    connected && (deviceState.isSimulated || deviceState.transport === "simulator");
  const isHardwareConnected = connected && !isSimulatorActive;

  const rawId = deviceInfo?.id || deviceState.deviceId || "";
  const activeDeviceId = rawId.trim().length > 0 ? rawId.trim() : null;

  return {
    isSimulatorActive,
    isHardwareConnected,
    activeDeviceId,
    includeSimulator: isSimulatorActive,
  };
}
