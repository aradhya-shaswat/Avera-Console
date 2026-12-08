import type { DeviceAdapter, DeviceEvent, DeviceEventHandler } from "./types";
import type { DeviceInfo, BatteryStatus, DeviceRuntimeConfig } from "@/lib/contracts/device";
import {
  WireV2StatusSchema,
  WireV2TelemetrySchema,
  mapV2StatusToDiagnostics,
  mapV2TelemetryToEvents,
} from "./v2-protocol";

export function normalizeWifiBaseUrl(host: string): string {
  const trimmed = host.trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new Error("Wi-Fi device host or IP address is required.");
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `http://${trimmed}`;
}

export class WifiAdapter implements DeviceAdapter {
  private _deviceId: string;
  readonly isSimulated = false;
  readonly transport = "wifi";

  private readonly baseUrl: string;
  private handlers: Set<DeviceEventHandler> = new Set();
  private eventSource: EventSource | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private connected = false;
  private cachedInfo: DeviceInfo | null = null;
  private lastBattery: BatteryStatus | null = null;

  constructor(host: string, deviceId: string = "AVERA-V2-WIFI") {
    this.baseUrl = normalizeWifiBaseUrl(host);
    this._deviceId = deviceId;
  }

  get deviceId(): string {
    return this._deviceId;
  }

  async connect(): Promise<void> {
    this.emit({ type: "connection_state", data: "connecting" });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const res = await fetch(`${this.baseUrl}/api/v2/status`, {
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${this.baseUrl}`);
      }

      const json = await res.json();
      const parsed = WireV2StatusSchema.safeParse(json);
      if (parsed.success) {
        const diag = mapV2StatusToDiagnostics(parsed.data);
        const resolvedId = parsed.data.device_id ?? parsed.data.id ?? this._deviceId;
        this._deviceId = resolvedId;
        this.cachedInfo = {
          id: resolvedId,
          name: resolvedId,
          model: "AVERA V2 (Wi-Fi)",
          firmwareVersion: diag.firmwareVersion,
          hardwareVersion: diag.hardware ?? "XIAO-ESP32C3",
          protocolVersion: diag.protocolVersion,
          manufacturer: "AVERA",
        };
        this.emit({ type: "device_info", data: this.cachedInfo });
        this.emit({ type: "device_status", data: diag });
      }

      this.connected = true;
      this.emit({ type: "connection_state", data: "connected" });
    } catch (error) {
      clearTimeout(timeout);
      this.connected = false;
      const isAbort =
        error instanceof Error &&
        (error.name === "AbortError" || /aborted/i.test(error.message));
      const message = isAbort
        ? `Timed out connecting to ${this.baseUrl} after 10s. Allow browser Local Network access if prompted and confirm you are on an HTTP origin on the same LAN.`
        : error instanceof Error
        ? error.message
        : "Failed to connect to Wi-Fi device";
      const surfacedError = isAbort ? new Error(message) : error;
      this.emit({
        type: "error",
        data: {
          message,
        },
      });
      this.emit({ type: "connection_state", data: "error" });
      throw surfacedError;
    }
  }

  async disconnect(): Promise<void> {
    await this.stopStreaming();
    this.connected = false;
    this.emit({ type: "connection_state", data: "disconnected" });
  }

  async getDeviceInfo(): Promise<DeviceInfo> {
    if (!this.connected) throw new Error("Device not connected");
    if (this.cachedInfo) return this.cachedInfo;
    return {
      id: this._deviceId,
      name: this._deviceId,
      model: "AVERA V2 (Wi-Fi)",
      manufacturer: "AVERA",
    };
  }

  async getBatteryStatus(): Promise<BatteryStatus | null> {
    return this.lastBattery;
  }

  async sendCommand(command: Record<string, unknown>): Promise<void> {
    const res = await fetch(`${this.baseUrl}/api/v2/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(command),
    });
    if (!res.ok) {
      throw new Error(`Config command failed (HTTP ${res.status})`);
    }
    const json = (await res.json()) as DeviceRuntimeConfig;
    this.emit({ type: "device_config", data: json });
  }

  async startStreaming(): Promise<void> {
    if (!this.connected) {
      await this.connect();
    }

    try {
      const cfgRes = await fetch(`${this.baseUrl}/api/v2/config`);
      if (cfgRes.ok) {
        const cfg = (await cfgRes.json()) as DeviceRuntimeConfig;
        this.emit({ type: "device_config", data: cfg });
      }
    } catch {}

    if (typeof EventSource !== "undefined") {
      this.eventSource = new EventSource(`${this.baseUrl}/api/v2/stream`);
      this.eventSource.addEventListener("telemetry", (ev: MessageEvent) => {
        this.processTelemetryPayload(ev.data);
      });
      this.eventSource.onerror = () => {
        if (this.eventSource) {
          this.eventSource.close();
          this.eventSource = null;
        }
        this.startPollingFallback();
      };
    } else {
      this.startPollingFallback();
    }
  }

  private startPollingFallback(): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(async () => {
      if (!this.connected) return;
      try {
        const res = await fetch(`${this.baseUrl}/api/v2/telemetry`);
        if (res.ok) {
          const text = await res.text();
          this.processTelemetryPayload(text);
        }
      } catch {}
    }, 1000);
  }

  processTelemetryPayload(rawJson: string): void {
    try {
      const json = JSON.parse(rawJson);
      const parsed = WireV2TelemetrySchema.safeParse(json);
      if (!parsed.success) return;
      for (const ev of mapV2TelemetryToEvents(parsed.data, "wifi")) {
        if (ev.type === "battery") {
          this.lastBattery = ev.data;
        }
        this.emit(ev);
      }
    } catch {}
  }

  async stopStreaming(): Promise<void> {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  addEventListener(handler: DeviceEventHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  private emit(event: DeviceEvent): void {
    for (const handler of this.handlers) {
      try {
        handler(event);
      } catch {}
    }
  }
}
