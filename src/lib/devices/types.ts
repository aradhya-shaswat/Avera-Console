import type {
  DeviceInfo,
  BatteryStatus,
  ConnectionState,
  DeviceDiagnostics,
  DeviceRuntimeConfig,
} from "@/lib/contracts/device";
import type {
  HeartRateRecord,
  PulseIntervalRecord,
  PpgSample,
  ImuSample,
  SpO2Record,
  SkinTemperatureRecord,
  AmbientTemperatureRecord,
  SignalQuality,
} from "@/lib/contracts/measurement";

export interface SensorErrorData {
  sensor: string;
  code: string;
  uptime_ms?: number;
  message?: string;
}

export type DeviceEvent =
  | { type: "heart_rate"; data: HeartRateRecord }
  | {
      type: "heart_rate_invalid";
      data: { quality: SignalQuality; fingerDetected: boolean; confidence?: number };
    }
  | { type: "pulse_interval"; data: PulseIntervalRecord }
  | { type: "ppg_sample"; data: PpgSample }
  | { type: "imu_sample"; data: ImuSample }
  | { type: "spo2"; data: SpO2Record }
  | {
      type: "spo2_invalid";
      data: { quality: SignalQuality; fingerDetected: boolean; confidence?: number };
    }
  | { type: "skin_temperature"; data: SkinTemperatureRecord }
  | { type: "skin_temperature_invalid"; data: { sensor: string } }
  | { type: "ambient_temperature"; data: AmbientTemperatureRecord }
  | { type: "sensor_error"; data: SensorErrorData }
  | { type: "battery"; data: BatteryStatus | null }
  | { type: "connection_state"; data: ConnectionState }
  | { type: "device_info"; data: DeviceInfo }
  | { type: "device_status"; data: DeviceDiagnostics }
  | { type: "device_config"; data: DeviceRuntimeConfig }
  | { type: "error"; data: { message: string; code?: string } };

export type DeviceEventHandler = (event: DeviceEvent) => void;

export interface DeviceAdapter {
  readonly deviceId: string;
  readonly isSimulated: boolean;
  readonly transport?: "simulator" | "ble" | "serial" | "wifi";

  connect(): Promise<void>;
  disconnect(): Promise<void>;
  getDeviceInfo(): Promise<DeviceInfo>;
  getBatteryStatus(): Promise<BatteryStatus | null>;
  startStreaming(): Promise<void>;
  stopStreaming(): Promise<void>;
  sendCommand?(command: Record<string, unknown>): Promise<void>;
  addEventListener(handler: DeviceEventHandler): () => void;
}

export interface BluetoothGATTCharacteristic {
  readonly value?: DataView;
  readValue(): Promise<DataView>;
  writeValue?(value: BufferSource): Promise<void>;
  writeValueWithResponse?(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  startNotifications(): Promise<BluetoothGATTCharacteristic>;
  stopNotifications(): Promise<BluetoothGATTCharacteristic>;
  addEventListener(type: string, listener: (this: this, ev: Event) => void): void;
  removeEventListener(type: string, listener: (this: this, ev: Event) => void): void;
}

export interface BluetoothGATTService {
  getCharacteristic(characteristic: string): Promise<BluetoothGATTCharacteristic>;
}

export interface BluetoothRemoteGATTServer {
  readonly connected: boolean;
  connect(): Promise<BluetoothRemoteGATTServer>;
  disconnect(): void;
  getPrimaryService(service: string): Promise<BluetoothGATTService>;
}

export interface BluetoothDevice extends EventTarget {
  readonly id: string;
  readonly name?: string;
  readonly gatt?: BluetoothRemoteGATTServer;
  readonly watchingAdvertisements?: boolean;
  watchAdvertisements?(options?: { signal?: AbortSignal }): Promise<void>;
  addEventListener(type: string, listener: (this: this, ev: Event) => void): void;
  removeEventListener(type: string, listener: (this: this, ev: Event) => void): void;
}

