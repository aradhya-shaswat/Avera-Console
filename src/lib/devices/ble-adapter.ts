import type {
  DeviceAdapter,
  DeviceEvent,
  DeviceEventHandler,
  BluetoothDevice,
  BluetoothGATTCharacteristic,
  BluetoothGATTService,
} from "./types";
import type { DeviceInfo, BatteryStatus, DeviceRuntimeConfig } from "@/lib/contracts/device";
import type {
  PpgSample,
  ImuSample,
  SkinTemperatureRecord,
  HeartRateRecord,
  PulseIntervalRecord,
  SpO2Record,
  SignalQuality,
} from "@/lib/contracts/measurement";
import { WireV2StatusSchema, mapV2StatusToDiagnostics } from "./v2-protocol";
import { generateId } from "@/lib/utils";

export const AVERA_BLE_UUIDS = {
  service: "a4e70001-f25b-4b10-8b9a-7a56113b0001",
  rawPpg: "a4e70002-f25b-4b10-8b9a-7a56113b0001",
  accelerometer: "a4e70003-f25b-4b10-8b9a-7a56113b0001",
  skinTemperature: "a4e70004-f25b-4b10-8b9a-7a56113b0001",
  heartRate: "a4e70005-f25b-4b10-8b9a-7a56113b0001",
  pulseIntervals: "a4e70006-f25b-4b10-8b9a-7a56113b0001",
  spO2: "a4e70007-f25b-4b10-8b9a-7a56113b0001",
  protocolVersion: "a4e70008-f25b-4b10-8b9a-7a56113b0001",
  batteryVoltage: "a4e70009-f25b-4b10-8b9a-7a56113b0001",
  deviceConfig: "a4e7000a-f25b-4b10-8b9a-7a56113b0001",
  deviceStatus: "a4e7000b-f25b-4b10-8b9a-7a56113b0001",
} as const;

const SKIN_TEMP_BASELINE_C = 33.0;

function mapQualityEnumV2(val: number): SignalQuality {
  switch (val) {
    case 4:
      return "excellent";
    case 3:
      return "good";
    case 2:
      return "fair";
    case 1:
      return "poor";
    default:
      return "invalid";
  }
}

export function decodeBlePpgBatch(view: DataView, deviceId: string, now = Date.now()): PpgSample[] {
  if (view.byteLength < 8) return [];

  let offset = 0;
  let count = 1;
  const ver = view.getUint8(0);
  if (view.byteLength >= 11 && (ver === 1 || ver === 2)) {
    count = view.getUint8(2) || 1;
    offset = 3;
  }

  const samples: PpgSample[] = [];
  for (let i = 0; i < count && offset + 8 <= view.byteLength; i++) {
    const red = view.getUint32(offset, true);
    const infrared = view.getUint32(offset + 4, true);
    offset += 8;

    samples.push({
      id: generateId(),
      timestamp: now,
      deviceId,
      source: "ble",
      green: 0,
      red,
      infrared,
      sampleRateHz: 50,
    });
  }
  return samples;
}

export function decodeBleAccelBatch(view: DataView, deviceId: string, now = Date.now()): ImuSample[] {
  if (view.byteLength < 6) return [];

  const samples: ImuSample[] = [];
  const ver = view.getUint8(0);

  if (ver === 2 && view.byteLength >= 9) {
    const count = view.getUint8(2) || 1;
    let offset = 3;
    for (let i = 0; i < count && offset + 6 <= view.byteLength; i++) {
      samples.push({
        id: generateId(),
        timestamp: now,
        deviceId,
        source: "ble",
        accelX: view.getInt16(offset, true) / 1000,
        accelY: view.getInt16(offset + 2, true) / 1000,
        accelZ: view.getInt16(offset + 4, true) / 1000,
        sampleRateHz: 50,
      });
      offset += 6;
    }
    return samples;
  }

  const offset = view.byteLength >= 8 ? 2 : 0;
  samples.push({
    id: generateId(),
    timestamp: now,
    deviceId,
    source: "ble",
    accelX: view.getInt16(offset, true) / 1000,
    accelY: view.getInt16(offset + 2, true) / 1000,
    accelZ: view.getInt16(offset + 4, true) / 1000,
    sampleRateHz: 50,
  });
  return samples;
}

export function decodeBleSkinTemp(
  view: DataView,
  deviceId: string,
  now = Date.now()
): { valid: boolean; record?: SkinTemperatureRecord } {
  if (view.byteLength < 2) return { valid: false };

  const celsius =
    view.byteLength >= 4 ? view.getFloat32(0, true) : view.getInt16(0, true) / 100;
  const validByte = view.byteLength >= 5 ? view.getUint8(4) === 1 : true;

  if (!validByte || !Number.isFinite(celsius) || celsius < 20 || celsius > 42) {
    return { valid: false };
  }

  const rounded = Math.round(celsius * 10) / 10;
  const flags = view.byteLength >= 6 ? view.getUint8(5) : 0;
  const qualityCode = (flags >> 1) & 0x07;
  const quality: SignalQuality =
    view.byteLength >= 6 ? mapQualityEnumV2(qualityCode) : "good";

  return {
    valid: true,
    record: {
      id: generateId(),
      timestamp: now,
      deviceId,
      source: "ble",
      celsius: rounded,
      deviationFromBaseline: Math.round((rounded - SKIN_TEMP_BASELINE_C) * 10) / 10,
      skinTempBaseline: SKIN_TEMP_BASELINE_C,
      isEstimate: true,
      quality,
    },
  };
}

export function decodeBleHeartRate(
  view: DataView,
  deviceId: string,
  now = Date.now()
): {
  valid: boolean;
  fingerDetected: boolean;
  quality: SignalQuality;
  confidence: number;
  record?: HeartRateRecord;
} {
  if (view.byteLength < 1) {
    return { valid: false, fingerDetected: false, quality: "invalid", confidence: 0 };
  }

  const bpm = view.getUint8(0);
  const confidence = view.byteLength > 1 ? view.getUint8(1) / 100 : 0.9;

  // v2 packet layout (>= 4 bytes) carries explicit validity & quality enum 0..4
  if (view.byteLength >= 4) {
    const quality = mapQualityEnumV2(view.getUint8(2));
    const flags = view.getUint8(3);
    const valid =
      (flags & 0x01) !== 0 &&
      bpm >= 20 &&
      bpm <= 300 &&
      quality !== "poor" &&
      quality !== "invalid";
    const fingerDetected = (flags & 0x02) !== 0;

    if (!valid) {
      return { valid: false, fingerDetected, quality, confidence };
    }

    return {
      valid: true,
      fingerDetected,
      quality,
      confidence,
      record: {
        id: generateId(),
        timestamp: now,
        deviceId,
        source: "ble",
        bpm,
        confidence,
        quality,
      },
    };
  }

  // Legacy 1–3 byte packet compatibility
  const legacyQVal = view.byteLength > 2 ? view.getUint8(2) : 2;
  const legacyQuality: SignalQuality =
    legacyQVal === 3 ? "excellent" : legacyQVal === 2 ? "good" : "fair";
  if (bpm < 20 || bpm > 300) {
    return { valid: false, fingerDetected: false, quality: "invalid", confidence: 0 };
  }
  return {
    valid: true,
    fingerDetected: true,
    quality: legacyQuality,
    confidence,
    record: {
      id: generateId(),
      timestamp: now,
      deviceId,
      source: "ble",
      bpm,
      confidence,
      quality: legacyQuality,
    },
  };
}

export function decodeBlePulseInterval(
  view: DataView,
  deviceId: string,
  now = Date.now()
): PulseIntervalRecord | null {
  if (view.byteLength < 2) return null;
  const intervalMs = view.getUint16(0, true);
  if (intervalMs < 200 || intervalMs > 3000) return null;
  const artifactFlag = view.byteLength >= 3 ? view.getUint8(2) !== 0 : false;
  return {
    id: generateId(),
    timestamp: now,
    deviceId,
    source: "ble",
    intervalMs,
    rrIntervalMs: intervalMs,
    artifactFlag,
  };
}

export function decodeBleSpO2(
  view: DataView,
  deviceId: string,
  now = Date.now()
): {
  valid: boolean;
  fingerDetected: boolean;
  quality: SignalQuality;
  confidence: number;
  record?: SpO2Record;
} {
  if (view.byteLength < 1) {
    return { valid: false, fingerDetected: false, quality: "invalid", confidence: 0 };
  }

  const percent = view.getUint8(0);
  if (view.byteLength >= 4) {
    const confidence = view.getUint8(1) / 100;
    const quality = mapQualityEnumV2(view.getUint8(2));
    const flags = view.getUint8(3);
    const valid = (flags & 0x01) !== 0 && percent >= 70 && percent <= 100;
    const fingerDetected = (flags & 0x04) !== 0;

    if (!valid) {
      return { valid: false, fingerDetected, quality, confidence };
    }
    return {
      valid: true,
      fingerDetected,
      quality,
      confidence,
      record: {
        id: generateId(),
        timestamp: now,
        deviceId,
        source: "ble",
        percent,
        confidence,
        isEstimate: true,
        quality,
      },
    };
  }

  if (percent < 70 || percent > 100) {
    return { valid: false, fingerDetected: false, quality: "invalid", confidence: 0 };
  }
  return {
    valid: true,
    fingerDetected: true,
    quality: "good",
    confidence: 0.85,
    record: {
      id: generateId(),
      timestamp: now,
      deviceId,
      source: "ble",
      percent,
      confidence: 0.85,
      isEstimate: true,
      quality: "good",
    },
  };
}

export function decodeBleBattery(view: DataView, now = Date.now()): BatteryStatus | null {
  if (view.byteLength < 2) return null;
  const available = view.getUint8(0);
  if (available === 0) return null;
  const percent = view.getUint8(1);
  if (percent > 100) return null;
  const charging = view.byteLength >= 5 ? view.getUint8(4) !== 0 : false;
  return {
    percent,
    isCharging: charging,
    measuredAt: now,
  };
}

export interface NavigatorWithBluetooth {
  bluetooth?: {
    requestDevice(options: {
      filters: { namePrefix: string }[];
      optionalServices: string[];
    }): Promise<BluetoothDevice>;
    getDevices?: () => Promise<BluetoothDevice[]>;
  };
}

export function findMatchingPermittedBleDevice(
  devices: BluetoothDevice[],
  preferredBtId?: string,
  preferredName?: string
): BluetoothDevice | null {
  if (devices.length === 0) return null;
  if (preferredBtId) {
    const byId = devices.find((d) => d.id === preferredBtId);
    if (byId) return byId;
  }
  if (preferredName) {
    const byName = devices.find((d) => d.name === preferredName);
    if (byName) return byName;
  }
  return (
    devices.find(
      (d) =>
        typeof d.name === "string" &&
        (d.name.startsWith("AVERA") || d.name.startsWith("AEVRA"))
    ) ?? null
  );
}

export class WebBluetoothAdapter implements DeviceAdapter {
  private _deviceId: string;
  readonly isSimulated = false;
  readonly transport = "ble";

  private handlers: Set<DeviceEventHandler> = new Set();
  private bluetoothDevice: BluetoothDevice | null = null;
  private averaService: BluetoothGATTService | null = null;
  private configChar: BluetoothGATTCharacteristic | null = null;
  private subscribedCharacteristics: {
    char: BluetoothGATTCharacteristic;
    listener: (this: BluetoothGATTCharacteristic, ev: Event) => void;
  }[] = [];
  private disconnectListener: ((ev: Event) => void) | null = null;
  private unloadListener: (() => void) | null = null;
  private batteryTimer: ReturnType<typeof setInterval> | null = null;
  private cachedDeviceInfo: DeviceInfo | null = null;

  constructor(deviceId: string = "AVERA-V2") {
    this._deviceId = deviceId;
  }

  get deviceId(): string {
    return this._deviceId;
  }

  getBluetoothDeviceId(): string | null {
    return this.bluetoothDevice?.id ?? null;
  }

  private registerUnloadCleanup(): void {
    if (typeof window === "undefined" || this.unloadListener) return;
    this.unloadListener = () => {
      this.cleanupStreaming();
      try {
        if (this.bluetoothDevice?.gatt?.connected) {
          this.bluetoothDevice.gatt.disconnect();
        }
      } catch {}
    };
    window.addEventListener("pagehide", this.unloadListener);
    window.addEventListener("beforeunload", this.unloadListener);
  }

  private unregisterUnloadCleanup(): void {
    if (typeof window === "undefined" || !this.unloadListener) return;
    window.removeEventListener("pagehide", this.unloadListener);
    window.removeEventListener("beforeunload", this.unloadListener);
    this.unloadListener = null;
  }

  private async attachConnectedDevice(device: BluetoothDevice): Promise<void> {
    this.bluetoothDevice = device;
    if (device.name) {
      this._deviceId = device.name;
    }

    if (!this.disconnectListener) {
      this.disconnectListener = () => {
        this.cleanupStreaming();
        this.unregisterUnloadCleanup();
        this.emit({ type: "connection_state", data: "disconnected" });
      };
      device.addEventListener("gattserverdisconnected", this.disconnectListener);
    }

    this.registerUnloadCleanup();
    this.emit({ type: "connection_state", data: "connected" });
  }

  private async waitForAdvertisement(device: BluetoothDevice, timeoutMs: number): Promise<boolean> {
    if (typeof device.watchAdvertisements !== "function") {
      return false;
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let onAd: (() => void) | null = null;

    try {
      const seen = await new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (result: boolean) => {
          if (settled) return;
          settled = true;
          resolve(result);
        };
        timer = setTimeout(() => finish(false), timeoutMs);
        onAd = () => finish(true);
        device.addEventListener("advertisementreceived", onAd);
        Promise.resolve(
          device.watchAdvertisements!({ signal: controller.signal })
        ).catch(() => finish(false));
      });
      return seen;
    } finally {
      if (timer) clearTimeout(timer);
      if (onAd) {
        try {
          device.removeEventListener("advertisementreceived", onAd);
        } catch {}
      }
      controller.abort();
    }
  }

  async connect(): Promise<void> {
    const nav =
      typeof navigator !== "undefined" ? (navigator as unknown as NavigatorWithBluetooth) : null;
    if (!nav?.bluetooth) {
      throw new Error(
        "Web Bluetooth API is not supported in this browser. Use Chrome/Edge or connect via USB Serial / Wi-Fi."
      );
    }

    this.emit({ type: "connection_state", data: "scanning" });

    try {
      const device = await nav.bluetooth.requestDevice({
        filters: [{ namePrefix: "AVERA" }, { namePrefix: "AEVRA" }],
        optionalServices: [
          AVERA_BLE_UUIDS.service,
          "battery_service",
          "heart_rate",
          "device_information",
        ],
      });

      this.bluetoothDevice = device;
      if (device.name) {
        this._deviceId = device.name;
      }

      this.emit({ type: "connection_state", data: "connecting" });

      if (!device.gatt) {
        throw new Error("GATT not available on device");
      }

      await device.gatt.connect();
      await this.attachConnectedDevice(device);
    } catch (error) {
      this.emit({
        type: "error",
        data: {
          message: error instanceof Error ? error.message : "Connection failed",
        },
      });
      this.emit({ type: "connection_state", data: "error" });
      throw error;
    }
  }

  async reconnectPermitted(options?: {
    preferredBtId?: string;
    preferredName?: string;
    adTimeoutMs?: number;
  }): Promise<boolean> {
    const nav =
      typeof navigator !== "undefined" ? (navigator as unknown as NavigatorWithBluetooth) : null;
    if (!nav?.bluetooth?.getDevices) {
      return false;
    }

    try {
      const devices = await nav.bluetooth.getDevices();
      const device = findMatchingPermittedBleDevice(
        devices,
        options?.preferredBtId,
        options?.preferredName ?? this._deviceId
      );
      if (!device?.gatt) {
        return false;
      }

      this.emit({ type: "connection_state", data: "connecting" });

      try {
        await device.gatt.connect();
      } catch {
        const heardAd = await this.waitForAdvertisement(device, options?.adTimeoutMs ?? 4500);
        if (!heardAd) {
          this.emit({ type: "connection_state", data: "disconnected" });
          return false;
        }
        await device.gatt.connect();
      }

      await this.attachConnectedDevice(device);
      return true;
    } catch {
      this.emit({ type: "connection_state", data: "disconnected" });
      return false;
    }
  }

  async disconnect(): Promise<void> {
    await this.stopStreaming();
    this.unregisterUnloadCleanup();
    if (this.bluetoothDevice && this.disconnectListener) {
      this.bluetoothDevice.removeEventListener("gattserverdisconnected", this.disconnectListener);
      this.disconnectListener = null;
    }
    if (this.bluetoothDevice?.gatt?.connected) {
      this.bluetoothDevice.gatt.disconnect();
    }
    this.bluetoothDevice = null;
    this.averaService = null;
    this.configChar = null;
    this.cachedDeviceInfo = null;
    this.emit({ type: "connection_state", data: "disconnected" });
  }

  async getDeviceInfo(): Promise<DeviceInfo> {
    if (!this.bluetoothDevice?.gatt?.connected) {
      throw new Error("Device not connected");
    }

    if (this.cachedDeviceInfo) {
      return this.cachedDeviceInfo;
    }

    const info: DeviceInfo = {
      id: this._deviceId,
      name: this.bluetoothDevice.name ?? this._deviceId,
      manufacturer: "AVERA",
    };

    try {
      const server = await this.bluetoothDevice.gatt.connect();

      try {
        const svc = await server.getPrimaryService(AVERA_BLE_UUIDS.service);
        this.averaService = svc;
        const protoChar = await svc.getCharacteristic(AVERA_BLE_UUIDS.protocolVersion);
        const view = await protoChar.readValue();
        const text = new TextDecoder().decode(view);
        if (text.startsWith("{")) {
          const parsed = JSON.parse(text) as {
            protocol_version?: string;
            firmware_version?: string;
            hardware?: string;
            device_id?: string;
          };
          if (parsed.device_id) {
            info.id = parsed.device_id;
            info.serialNumber = parsed.device_id;
            this._deviceId = parsed.device_id;
          }
          if (parsed.protocol_version) info.protocolVersion = parsed.protocol_version;
          if (parsed.firmware_version) info.firmwareVersion = parsed.firmware_version;
          if (parsed.hardware) info.hardwareVersion = parsed.hardware;
        } else if (text.trim()) {
          info.protocolVersion = text.trim();
        }
      } catch {}

      // Try standard Device Information service (0x180A)
      try {
        const dis = await server.getPrimaryService("device_information");
        const decoder = new TextDecoder();
        try {
          info.model = decoder.decode(await (await dis.getCharacteristic("model_number_string")).readValue());
        } catch {}
        try {
          if (!info.firmwareVersion) {
            info.firmwareVersion = decoder.decode(
              await (await dis.getCharacteristic("firmware_revision_string")).readValue()
            );
          }
        } catch {}
      } catch {}
    } catch {}

    this.cachedDeviceInfo = info;
    return info;
  }

  async getBatteryStatus(): Promise<BatteryStatus | null> {
    if (!this.bluetoothDevice?.gatt?.connected) {
      throw new Error("Device not connected");
    }
    const server = await this.bluetoothDevice.gatt.connect();

    // 1. Prefer AVERA custom battery characteristic (explicitly flags available=0 when no fuel gauge)
    try {
      const svc = this.averaService ?? (await server.getPrimaryService(AVERA_BLE_UUIDS.service));
      const batChar = await svc.getCharacteristic(AVERA_BLE_UUIDS.batteryVoltage);
      const val = await batChar.readValue();
      return decodeBleBattery(val);
    } catch {}

    // 2. Standard Battery Service fallback
    try {
      const service = await server.getPrimaryService("battery_service");
      const characteristic = await service.getCharacteristic("battery_level");
      const value = await characteristic.readValue();
      const pct = value.getUint8(0);
      if (pct > 100) return null;
      return {
        percent: pct,
        isCharging: false,
        measuredAt: Date.now(),
      };
    } catch {
      return null;
    }
  }

  async sendCommand(command: Record<string, unknown>): Promise<void> {
    if (!this.bluetoothDevice?.gatt?.connected) {
      throw new Error("Device not connected");
    }
    if (!this.configChar) {
      const server = await this.bluetoothDevice.gatt.connect();
      const svc = this.averaService ?? (await server.getPrimaryService(AVERA_BLE_UUIDS.service));
      this.averaService = svc;
      this.configChar = await svc.getCharacteristic(AVERA_BLE_UUIDS.deviceConfig);
    }

    const bytes = new TextEncoder().encode(JSON.stringify(command));
    if (this.configChar.writeValueWithResponse) {
      await this.configChar.writeValueWithResponse(bytes);
    } else if (this.configChar.writeValue) {
      await this.configChar.writeValue(bytes);
    } else if (this.configChar.writeValueWithoutResponse) {
      await this.configChar.writeValueWithoutResponse(bytes);
    } else {
      throw new Error("BLE config characteristic does not support write operations.");
    }
  }

  private async subscribe(
    svc: BluetoothGATTService,
    uuid: string,
    onValue: (view: DataView) => void
  ): Promise<BluetoothGATTCharacteristic | null> {
    try {
      const char = await svc.getCharacteristic(uuid);
      await char.startNotifications();
      const listener = (e: Event) => {
        const target = e.target as unknown as BluetoothGATTCharacteristic;
        if (target?.value) {
          onValue(target.value);
        }
      };
      char.addEventListener("characteristicvaluechanged", listener);
      this.subscribedCharacteristics.push({ char, listener });
      return char;
    } catch {
      return null;
    }
  }

  async startStreaming(): Promise<void> {
    if (!this.bluetoothDevice?.gatt?.connected) {
      throw new Error("Device not connected");
    }

    const server = await this.bluetoothDevice.gatt.connect();
    try {
      this.averaService = await server.getPrimaryService(AVERA_BLE_UUIDS.service);
    } catch {
      this.averaService = null;
    }

    if (!this.averaService) return;

    await this.subscribe(this.averaService, AVERA_BLE_UUIDS.rawPpg, (view) => {
      for (const sample of decodeBlePpgBatch(view, this._deviceId)) {
        this.emit({ type: "ppg_sample", data: sample });
      }
    });

    await this.subscribe(this.averaService, AVERA_BLE_UUIDS.accelerometer, (view) => {
      for (const sample of decodeBleAccelBatch(view, this._deviceId)) {
        this.emit({ type: "imu_sample", data: sample });
      }
    });

    await this.subscribe(this.averaService, AVERA_BLE_UUIDS.skinTemperature, (view) => {
      const decoded = decodeBleSkinTemp(view, this._deviceId);
      if (decoded.valid && decoded.record) {
        this.emit({ type: "skin_temperature", data: decoded.record });
      } else {
        this.emit({ type: "skin_temperature_invalid", data: { sensor: "TMP117" } });
      }
    });

    await this.subscribe(this.averaService, AVERA_BLE_UUIDS.heartRate, (view) => {
      const decoded = decodeBleHeartRate(view, this._deviceId);
      if (decoded.valid && decoded.record) {
        this.emit({ type: "heart_rate", data: decoded.record });
      } else {
        this.emit({
          type: "heart_rate_invalid",
          data: {
            quality: decoded.quality,
            fingerDetected: decoded.fingerDetected,
            confidence: decoded.confidence,
          },
        });
      }
    });

    await this.subscribe(this.averaService, AVERA_BLE_UUIDS.pulseIntervals, (view) => {
      const ppi = decodeBlePulseInterval(view, this._deviceId);
      if (ppi) {
        this.emit({ type: "pulse_interval", data: ppi });
      }
    });

    await this.subscribe(this.averaService, AVERA_BLE_UUIDS.spO2, (view) => {
      const decoded = decodeBleSpO2(view, this._deviceId);
      if (decoded.valid && decoded.record) {
        this.emit({ type: "spo2", data: decoded.record });
      } else {
        this.emit({
          type: "spo2_invalid",
          data: {
            quality: decoded.quality,
            fingerDetected: decoded.fingerDetected,
            confidence: decoded.confidence,
          },
        });
      }
    });

    await this.subscribe(this.averaService, AVERA_BLE_UUIDS.batteryVoltage, (view) => {
      this.emit({ type: "battery", data: decodeBleBattery(view) });
    });

    const decoder = new TextDecoder();
    await this.subscribe(this.averaService, AVERA_BLE_UUIDS.deviceStatus, (view) => {
      try {
        const json = JSON.parse(decoder.decode(view));
        const parsed = WireV2StatusSchema.safeParse(json);
        if (parsed.success) {
          this.emit({ type: "device_status", data: mapV2StatusToDiagnostics(parsed.data) });
        }
      } catch {}
    });

    this.configChar = await this.subscribe(this.averaService, AVERA_BLE_UUIDS.deviceConfig, (view) => {
      try {
        const json = JSON.parse(decoder.decode(view)) as DeviceRuntimeConfig;
        this.emit({ type: "device_config", data: json });
      } catch {}
    });

    // Initial read of config & status so UI populates immediately
    try {
      if (this.configChar) {
        const cfgView = await this.configChar.readValue();
        this.emit({ type: "device_config", data: JSON.parse(decoder.decode(cfgView)) as DeviceRuntimeConfig });
      }
    } catch {}

    try {
      const statusChar = await this.averaService.getCharacteristic(AVERA_BLE_UUIDS.deviceStatus);
      const stView = await statusChar.readValue();
      const parsed = WireV2StatusSchema.safeParse(JSON.parse(decoder.decode(stView)));
      if (parsed.success) {
        this.emit({ type: "device_status", data: mapV2StatusToDiagnostics(parsed.data) });
      }
    } catch {}

    this.batteryTimer = setInterval(async () => {
      try {
        const battery = await this.getBatteryStatus();
        this.emit({ type: "battery", data: battery });
      } catch {}
    }, 30000);
  }

  async stopStreaming(): Promise<void> {
    this.cleanupStreaming();
  }

  private cleanupStreaming(): void {
    if (this.batteryTimer) {
      clearInterval(this.batteryTimer);
      this.batteryTimer = null;
    }

    for (const sub of this.subscribedCharacteristics) {
      try {
        sub.char.removeEventListener("characteristicvaluechanged", sub.listener);
        sub.char.stopNotifications();
      } catch {}
    }
    this.subscribedCharacteristics = [];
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
