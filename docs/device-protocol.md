# AEVRA Device Protocol & Hardware Integration

The AEVRA device abstraction decouples the user interface from low-level communication protocols across **Simulator**, **BLE (Web Bluetooth)**, **USB Serial (Web Serial)**, and **Wi-Fi (HTTP + SSE)**.

> Authoritative firmware protocol specification: `Avera-Firmware/protocol/device-protocol-v2.md` (Protocol `2.0`).

---

## 1. DeviceAdapter Interface

```typescript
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
```

---

## 2. Supported Adapters

### 2.1 SimulatorAdapter
Deterministic synthetic sensor generator simulating physiological states (`resting`, `exercising`, `sleeping`, `motion_artifact`, `poor_contact`, `disconnected`).

### 2.2 WebBluetoothAdapter (Primary Wireless — Protocol v2.0)
Interfaces with physical `AVERA-V2-XXXX` XIAO ESP32-C3 devices using Web Bluetooth (`navigator.bluetooth`, supported on Chrome/Edge).

#### Standard Services
| Service | UUID | Usage |
|---|---|---|
| Device Information | `0x180A` | Manufacturer, Model, Serial Number, Firmware & Hardware revisions |
| Heart Rate | `0x180D` | Standard HR measurement (only when valid) |
| Battery Service | `0x180F` | Battery % (only exposed when hardware fuel gauge is detected) |

#### AEVRA / AVERA Custom Service (`a4e70001-f25b-4b10-8b9a-7a56113b0001`)
| Characteristic | UUID | Format |
|---|---|---|
| Raw PPG (Batched) | `a4e70002-f25b-4b10-8b9a-7a56113b0001` | `[ver:u8, seq:u8, count:u8]` + `count * [red:u32, ir:u32]` LE |
| Accelerometer (Batched/Single) | `a4e70003-f25b-4b10-8b9a-7a56113b0001` | v2: `[2, seq:u8, count:u8]` + `count * [x_mg:i16, y_mg:i16, z_mg:i16]` LE (`1000 mg = 1 g`) |
| Skin/Contact Temp | `a4e70004-f25b-4b10-8b9a-7a56113b0001` | `[temp_c:f32, valid:u8, flags:u8]` LE (TMP117 sensor/skin-contact temperature, not core body temp) |
| Heart Rate | `a4e70005-f25b-4b10-8b9a-7a56113b0001` | `[bpm:u8, conf_pct:u8, quality:u8, flags:u8, ppi_ms:u16]` LE |
| Pulse Intervals | `a4e70006-f25b-4b10-8b9a-7a56113b0001` | `[interval_ms:u16, artifact_flag:u8]` LE |
| SpO₂ (Estimate) | `a4e70007-f25b-4b10-8b9a-7a56113b0001` | `[spo2_pct:u8, conf_pct:u8, quality:u8, flags:u8, ratio_x1000:u16]` LE |
| Protocol Version | `a4e70008-f25b-4b10-8b9a-7a56113b0001` | UTF-8 JSON `{ protocol_version, firmware_version, hardware, device_id }` |
| Battery Telemetry | `a4e70009-f25b-4b10-8b9a-7a56113b0001` | `[available:u8, percent:u8, mv:u16, charging:u8]` LE |
| Device Config (R/W/N) | `a4e7000a-f25b-4b10-8b9a-7a56113b0001` | UTF-8 JSON command/config payload (`set_config`, `set_wifi`, `reinit_sensors`, `deep_sleep`) |
| Device Status (R/N) | `a4e7000b-f25b-4b10-8b9a-7a56113b0001` | UTF-8 JSON compact diagnostics (`max`, `adx`, `tmp`, `fg`, `i2c_err`, `finger`, `steps`, `act`, `wifi`) |

### 2.3 WebSerialAdapter (USB Serial — Protocol v1 & v2)
- Supports legacy `v: 1` (`AVERA-UNO-DEV`, DHT11 `ambient_temperature_c` strictly isolated from skin temperature).
- Supports `v: 2` (`AVERA-V2-*`, XIAO ESP32-C3) NDJSON `hello`, `telemetry`, `waveform`, `status`, `sensor_error`, and `config_ack`, plus bidirectional JSON command writes over `port.writable`.

### 2.4 WifiAdapter (Optional LAN HTTP + SSE — Protocol v2.0)
Connects to an AVERA V2 device on the local network (`http://<host-or-ip>`) via `/api/v2/status`, `/api/v2/stream` (SSE), and `/api/v2/config`. Works in all browsers, including Firefox/Safari/iOS where Web Bluetooth is unavailable.
