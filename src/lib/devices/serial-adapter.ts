import { z } from "zod";
import type { DeviceAdapter, DeviceEvent, DeviceEventHandler } from "./types";
import type { DeviceInfo, BatteryStatus, DeviceRuntimeConfig } from "@/lib/contracts/device";
import type { AmbientTemperatureRecord } from "@/lib/contracts/measurement";
import {
  WireV2HelloSchema,
  WireV2TelemetrySchema,
  WireV2WaveformSchema,
  WireV2StatusSchema,
  WireV2SensorErrorSchema,
  mapV2TelemetryToEvents,
  mapV2StatusToDiagnostics,
} from "./v2-protocol";
import { generateId } from "@/lib/utils";

const MAX_LINE_CHARS = 4096;

export interface SerialPortOptions {
  baudRate: number;
  dataBits?: 7 | 8;
  stopBits?: 1 | 2;
  parity?: "none" | "even" | "odd";
  bufferSize?: number;
  flowControl?: "none" | "hardware";
}

export interface SerialPortInfo {
  usbVendorId?: number;
  usbProductId?: number;
}

export interface SerialPortSignals {
  dataTerminalReady?: boolean;
  requestToSend?: boolean;
  break?: boolean;
}

export interface SerialPort extends EventTarget {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  open(options: SerialPortOptions): Promise<void>;
  close(): Promise<void>;
  getInfo(): SerialPortInfo;
  setSignals?(signals: SerialPortSignals): Promise<void>;
  forget?(): Promise<void>;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
}

export interface Serial extends EventTarget {
  requestPort(options?: { filters?: { usbVendorId?: number; usbProductId?: number }[] }): Promise<SerialPort>;
  getPorts(): Promise<SerialPort[]>;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
}

export interface NavigatorWithSerial {
  serial?: Serial;
}

// Protocol v1 (AVERA-UNO-DEV Arduino Uno + DHT11)
export const WireHelloSchema = z.object({
  v: z.literal(1),
  type: z.literal("hello"),
  device: z.string().min(1),
  firmware: z.string().min(1),
});

export type WireHello = z.infer<typeof WireHelloSchema>;

export const WireTelemetrySchema = z.object({
  v: z.literal(1),
  type: z.literal("telemetry"),
  device: z.string().min(1),
  seq: z.number().int().nonnegative(),
  uptime_ms: z.number().int().nonnegative(),
  sensors: z.object({
    ambient_temperature_c: z.number().min(0).max(50),
  }),
});

export type WireTelemetry = z.infer<typeof WireTelemetrySchema>;

export const WireSensorErrorSchema = z.object({
  v: z.literal(1),
  type: z.literal("sensor_error"),
  device: z.string().min(1),
  sensor: z.string().min(1),
  code: z.string().min(1),
  uptime_ms: z.number().int().nonnegative(),
});

export type WireSensorError = z.infer<typeof WireSensorErrorSchema>;

export class WebSerialAdapter implements DeviceAdapter {
  private _deviceId: string;
  readonly isSimulated = false;
  readonly transport = "serial";

  private port: SerialPort | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private isReading = false;
  private readPromise: Promise<void> | null = null;
  private handlers: Set<DeviceEventHandler> = new Set();
  private deviceName: string;
  private deviceModel: string;
  private hardwareVersion: string | undefined;
  private protocolVersion: string | undefined;
  private manufacturer: string;
  private firmwareVersion: string | null = null;
  private lastBattery: BatteryStatus | null = null;
  private lastSeq: number | null = null;
  private lastUptimeMs: number | null = null;
  private lastTelemetryAt: number | null = null;
  private lastPacketAt: number | null = null;
  private lineBuffer: string = "";
  private disconnectListener: ((event: Event) => void) | null = null;
  private isOpened = false;
  private readonly strictTargetId: boolean;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(deviceId: string = "AVERA-UNO-DEV", port: SerialPort | null = null) {
    this._deviceId = deviceId;
    this.deviceName = deviceId;
    this.port = port;
    this.strictTargetId = deviceId === "AVERA-UNO-DEV";
    this.deviceModel = deviceId.startsWith("AVERA-V2")
      ? "AVERA V2 (XIAO ESP32-C3)"
      : "Arduino Uno (Rev3)";
    this.manufacturer = deviceId.startsWith("AVERA-V2") ? "AVERA" : "Arduino";

    if (typeof window !== "undefined") {
      window.addEventListener("beforeunload", () => {
        if (this.reader) {
          try {
            this.reader.cancel();
          } catch {}
        }
      });
    }
  }

  get deviceId(): string {
    return this._deviceId;
  }

  private matchesTargetDevice(incomingDeviceId: string): boolean {
    if (this.strictTargetId) {
      return incomingDeviceId === this._deviceId;
    }
    if (this._deviceId === "auto" || this._deviceId === "AVERA-V2") {
      return incomingDeviceId.startsWith("AVERA-");
    }
    return incomingDeviceId === this._deviceId;
  }

  async connect(): Promise<void> {
    if (this.port && this.isOpened) {
      this.emit({ type: "connection_state", data: "connected" });
      return;
    }

    if (this.port && !this.isOpened) {
      this.emit({ type: "connection_state", data: "connecting" });
      try {
        await this.openPort(this.port);
        this.emit({ type: "connection_state", data: "connected" });
        return;
      } catch (error) {
        this.emit({
          type: "error",
          data: {
            message: error instanceof Error ? error.message : "Serial port open failed",
          },
        });
        this.emit({ type: "connection_state", data: "error" });
        throw error;
      }
    }

    const nav = typeof navigator !== "undefined" ? (navigator as unknown as NavigatorWithSerial) : null;
    if (!nav?.serial) {
      const message = "Web Serial API is not supported in this environment.";
      this.emit({ type: "error", data: { message } });
      this.emit({ type: "connection_state", data: "error" });
      throw new Error(message);
    }

    this.emit({ type: "connection_state", data: "connecting" });

    try {
      this.port = await nav.serial.requestPort();
      await this.openPort(this.port);
      this.emit({ type: "connection_state", data: "connected" });
    } catch (error) {
      this.port = null;
      this.isOpened = false;
      this.emit({
        type: "error",
        data: {
          message: error instanceof Error ? error.message : "Serial connection failed",
        },
      });
      this.emit({ type: "connection_state", data: "error" });
      throw error;
    }
  }

  private async openPort(port: SerialPort): Promise<void> {
    try {
      await port.open({
        baudRate: 115200,
        dataBits: 8,
        stopBits: 1,
        parity: "none",
      });
    } catch (openErr: unknown) {
      const isAlreadyOpen =
        openErr instanceof Error &&
        (openErr.name === "InvalidStateError" || openErr.message.includes("already open"));
      if (!isAlreadyOpen) {
        throw openErr;
      }
    }
    this.isOpened = true;
    this.registerDisconnectListener();
    if (port.setSignals) {
      try {
        await port.setSignals({ dataTerminalReady: false });
        await new Promise((r) => setTimeout(r, 100));
        await port.setSignals({ dataTerminalReady: true });
      } catch {}
    }
  }

  async disconnect(): Promise<void> {
    await this.stopStreaming();
    this.removeDisconnectListener();

    if (this.port && this.isOpened) {
      try {
        await this.port.close();
      } catch {}
    }

    this.isOpened = false;
    this.port = null;
    this.lineBuffer = "";
    this.emit({ type: "connection_state", data: "disconnected" });
  }

  async sendCommand(command: Record<string, unknown>): Promise<void> {
    if (!this.port?.writable) {
      throw new Error("Serial port writable stream is not available.");
    }
    const task = this.writeQueue.then(async () => {
      if (!this.port?.writable) {
        throw new Error("Serial port writable stream is not available.");
      }
      const writer = this.port.writable.getWriter();
      try {
        const encoded = new TextEncoder().encode(`${JSON.stringify(command)}\n`);
        await writer.write(encoded);
      } finally {
        writer.releaseLock();
      }
    });
    this.writeQueue = task.catch(() => {});
    return task;
  }

  async startStreaming(): Promise<void> {
    if (this.isReading) return;

    if (!this.port || !this.isOpened) {
      await this.connect();
    }

    if (!this.port?.readable) {
      throw new Error("Serial port readable stream is not available.");
    }

    this.isReading = true;
    this.readPromise = this.readLoop();

    // Prompt ESP32-C3 v2 devices sequentially for immediate hello/status/config
    if (!this.strictTargetId && this.port?.writable) {
      void (async () => {
        try {
          await this.sendCommand({ cmd: "hello" });
          await this.sendCommand({ cmd: "get_status" });
          await this.sendCommand({ cmd: "get_config" });
        } catch {}
      })();
    }
  }

  async stopStreaming(): Promise<void> {
    if (!this.isReading) return;

    this.isReading = false;

    if (this.reader) {
      try {
        await this.reader.cancel();
      } catch {}
      try {
        this.reader.releaseLock();
      } catch {}
      this.reader = null;
    }

    if (this.readPromise) {
      try {
        await this.readPromise;
      } catch {}
      this.readPromise = null;
    }
  }

  private async readLoop(): Promise<void> {
    if (!this.port?.readable) return;

    try {
      this.reader = this.port.readable.getReader();
      const decoder = new TextDecoder("utf-8");

      while (this.isReading) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value) {
          const chunkText = decoder.decode(value, { stream: true });
          this.handleChunk(chunkText);
        }
      }
    } catch (error) {
      if (this.isReading) {
        this.emit({
          type: "error",
          data: {
            message: error instanceof Error ? error.message : "Serial stream read error",
          },
        });
        this.handlePortDisconnected();
      }
    } finally {
      if (this.reader) {
        try {
          this.reader.releaseLock();
        } catch {}
        this.reader = null;
      }
    }
  }

  handleChunk(text: string): void {
    this.lineBuffer += text;
    const lines = this.lineBuffer.split(/\r?\n/);
    this.lineBuffer = lines.pop() ?? "";

    if (this.lineBuffer.length > MAX_LINE_CHARS) {
      this.lineBuffer = "";
    }

    for (const line of lines) {
      if (line.length <= MAX_LINE_CHARS) {
        this.handleLine(line);
      }
    }
  }

  handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let json: unknown;
    try {
      json = JSON.parse(trimmed);
    } catch {
      return;
    }

    this.handleParsedMessage(json);
  }

  handleParsedMessage(json: unknown): void {
    if (!json || typeof json !== "object") return;
    const record = json as Record<string, unknown>;

    if (record.v === 2) {
      this.handleV2Message(json, record);
      return;
    }

    if (record.type === "hello") {
      const parsed = WireHelloSchema.safeParse(json);
      if (parsed.success && this.matchesTargetDevice(parsed.data.device)) {
        this._deviceId = parsed.data.device;
        this.firmwareVersion = parsed.data.firmware;
        this.deviceName = parsed.data.device;
        this.protocolVersion = "1.0";
        this.deviceModel = "Arduino Uno (Rev3)";
        this.manufacturer = "Arduino";
        this.lastPacketAt = Date.now();
        this.emit({
          type: "device_info",
          data: {
            id: this._deviceId,
            name: this.deviceName,
            model: this.deviceModel,
            firmwareVersion: this.firmwareVersion,
            protocolVersion: this.protocolVersion,
            manufacturer: this.manufacturer,
          },
        });
      }
      return;
    }

    if (record.type === "telemetry") {
      const parsed = WireTelemetrySchema.safeParse(json);
      if (parsed.success && this.matchesTargetDevice(parsed.data.device)) {
        const now = Date.now();
        this.lastPacketAt = now;
        this.lastTelemetryAt = now;
        this.lastSeq = parsed.data.seq;
        this.lastUptimeMs = parsed.data.uptime_ms;

        const ambientRecord: AmbientTemperatureRecord = {
          id: generateId(),
          timestamp: now,
          deviceId: parsed.data.device,
          source: "serial",
          celsius: parsed.data.sensors.ambient_temperature_c,
          sensor: "DHT11",
        };

        this.emit({ type: "ambient_temperature", data: ambientRecord });
      }
      return;
    }

    if (record.type === "sensor_error") {
      const parsed = WireSensorErrorSchema.safeParse(json);
      if (parsed.success && this.matchesTargetDevice(parsed.data.device)) {
        this.lastPacketAt = Date.now();
        this.emit({
          type: "sensor_error",
          data: {
            sensor: parsed.data.sensor,
            code: parsed.data.code,
            uptime_ms: parsed.data.uptime_ms,
          },
        });
      }
    }
  }

  private handleV2Message(json: unknown, record: Record<string, unknown>): void {
    if (record.type === "hello") {
      const parsed = WireV2HelloSchema.safeParse(json);
      if (parsed.success && this.matchesTargetDevice(parsed.data.device)) {
        this._deviceId = parsed.data.device;
        this.deviceName = parsed.data.device;
        this.firmwareVersion = parsed.data.firmware;
        this.hardwareVersion = parsed.data.hardware ?? "XIAO-ESP32C3";
        this.protocolVersion = parsed.data.protocol_version ?? "2.0";
        this.deviceModel = "AVERA V2 (XIAO ESP32-C3)";
        this.manufacturer = "AVERA";
        this.lastPacketAt = Date.now();

        this.emit({
          type: "device_info",
          data: {
            id: this._deviceId,
            name: this.deviceName,
            model: this.deviceModel,
            firmwareVersion: this.firmwareVersion,
            hardwareVersion: this.hardwareVersion,
            protocolVersion: this.protocolVersion,
            manufacturer: this.manufacturer,
          },
        });
      }
      return;
    }

    if (record.type === "telemetry") {
      const parsed = WireV2TelemetrySchema.safeParse(json);
      if (parsed.success && this.matchesTargetDevice(parsed.data.device.id)) {
        const now = Date.now();
        this.lastPacketAt = now;
        this.lastTelemetryAt = now;
        this.lastSeq = parsed.data.seq;
        this.lastUptimeMs = parsed.data.uptime_ms;

        if (this._deviceId === "auto" || this._deviceId === "AVERA-V2") {
          this._deviceId = parsed.data.device.id;
          this.deviceName = parsed.data.device.id;
        }
        if (parsed.data.device.firmware_version) {
          this.firmwareVersion = parsed.data.device.firmware_version;
        }
        this.protocolVersion = parsed.data.protocol_version ?? "2.0";
        this.hardwareVersion = parsed.data.device.hardware ?? "XIAO-ESP32C3";
        this.deviceModel = "AVERA V2 (XIAO ESP32-C3)";
        this.manufacturer = "AVERA";

        const events = mapV2TelemetryToEvents(parsed.data, "usb_serial");
        for (const ev of events) {
          if (ev.type === "battery") {
            this.lastBattery = ev.data;
          }
          this.emit(ev);
        }
      }
      return;
    }

    if (record.type === "waveform") {
      const parsed = WireV2WaveformSchema.safeParse(json);
      if (parsed.success && this.matchesTargetDevice(parsed.data.device)) {
        const now = Date.now();
        this.lastPacketAt = now;
        const deviceId = parsed.data.device;
        const ppgRate = parsed.data.ppg_hz ?? 50;
        const imuRate = parsed.data.imu_hz ?? 50;

        for (const [red, infrared] of parsed.data.ppg ?? []) {
          this.emit({
            type: "ppg_sample",
            data: {
              id: generateId(),
              timestamp: now,
              deviceId,
              source: "usb_serial",
              green: 0,
              red,
              infrared,
              sampleRateHz: ppgRate,
            },
          });
        }

        for (const [xMg, yMg, zMg] of parsed.data.imu ?? []) {
          this.emit({
            type: "imu_sample",
            data: {
              id: generateId(),
              timestamp: now,
              deviceId,
              source: "usb_serial",
              accelX: xMg / 1000,
              accelY: yMg / 1000,
              accelZ: zMg / 1000,
              sampleRateHz: imuRate,
            },
          });
        }
      }
      return;
    }

    if (record.type === "status") {
      const parsed = WireV2StatusSchema.safeParse(json);
      if (parsed.success) {
        this.lastPacketAt = Date.now();
        this.emit({
          type: "device_status",
          data: mapV2StatusToDiagnostics(parsed.data),
        });
      }
      return;
    }

    if (record.type === "config" || record.type === "config_ack") {
      this.lastPacketAt = Date.now();
      this.emit({
        type: "device_config",
        data: record as unknown as DeviceRuntimeConfig,
      });
      return;
    }

    if (record.type === "sensor_error") {
      const parsed = WireV2SensorErrorSchema.safeParse(json);
      if (parsed.success && this.matchesTargetDevice(parsed.data.device)) {
        this.lastPacketAt = Date.now();
        this.emit({
          type: "sensor_error",
          data: {
            sensor: parsed.data.sensor,
            code: parsed.data.code,
            uptime_ms: parsed.data.uptime_ms,
          },
        });
      }
    }
  }

  private registerDisconnectListener(): void {
    if (this.disconnectListener !== null) return;

    const nav =
      typeof navigator !== "undefined" ? (navigator as unknown as NavigatorWithSerial) : null;
    if (!nav?.serial) return;

    this.disconnectListener = (event: Event) => {
      const serialEvent = event as { port?: SerialPort };
      if (!serialEvent.port || serialEvent.port === this.port) {
        this.handlePortDisconnected();
      }
    };

    nav.serial.addEventListener("disconnect", this.disconnectListener);
  }

  private removeDisconnectListener(): void {
    if (!this.disconnectListener) return;

    const nav =
      typeof navigator !== "undefined" ? (navigator as unknown as NavigatorWithSerial) : null;
    nav?.serial?.removeEventListener("disconnect", this.disconnectListener);
    this.disconnectListener = null;
  }

  private handlePortDisconnected(): void {
    this.removeDisconnectListener();
    this.isReading = false;
    if (this.reader) {
      try {
        void this.reader.cancel().catch(() => {});
      } catch {}
    }
    this.isOpened = false;
    this.port = null;
    this.lineBuffer = "";
    this.emit({ type: "connection_state", data: "disconnected" });
  }

  async getDeviceInfo(): Promise<DeviceInfo> {
    return {
      id: this._deviceId,
      name: this.deviceName,
      model: this.deviceModel,
      firmwareVersion: this.firmwareVersion ?? undefined,
      hardwareVersion: this.hardwareVersion,
      protocolVersion: this.protocolVersion,
      manufacturer: this.manufacturer,
    };
  }

  async getBatteryStatus(): Promise<BatteryStatus | null> {
    return this.lastBattery;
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

  getLastTelemetryTimestamp(): number | null {
    return this.lastTelemetryAt;
  }

  getLastPacketTimestamp(): number | null {
    return this.lastPacketAt;
  }

  getLastSequence(): number | null {
    return this.lastSeq;
  }

  isTelemetryFresh(thresholdMs: number = 5000): boolean {
    return this.lastTelemetryAt !== null && Date.now() - this.lastTelemetryAt <= thresholdMs;
  }

  isTransportAlive(thresholdMs: number = 5000): boolean {
    return this.lastPacketAt !== null && Date.now() - this.lastPacketAt <= thresholdMs;
  }
}
