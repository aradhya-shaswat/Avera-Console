import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  decodeBlePpgBatch,
  decodeBleAccelBatch,
  decodeBleSkinTemp,
  decodeBleHeartRate,
  decodeBlePulseInterval,
  decodeBleSpO2,
  decodeBleBattery,
} from "@/lib/devices/ble-adapter";
import { WebSerialAdapter, type SerialPort } from "@/lib/devices/serial-adapter";
import { WifiAdapter, normalizeWifiBaseUrl } from "@/lib/devices/wifi-adapter";
import { deviceManager } from "@/lib/devices/device-manager";
import { useDeviceStore, useMetricsStore } from "@/store";
import type { DeviceEvent } from "@/lib/devices/types";

vi.mock("@/lib/db/client/dexie", () => ({
  db: {
    heartRate: { bulkPut: vi.fn().mockResolvedValue(undefined) },
    pulseIntervals: { bulkPut: vi.fn().mockResolvedValue(undefined) },
    temperature: { bulkPut: vi.fn().mockResolvedValue(undefined) },
    ambientTemperature: { bulkPut: vi.fn().mockResolvedValue(undefined) },
    spO2: { bulkPut: vi.fn().mockResolvedValue(undefined) },
    imuSamples: { bulkPut: vi.fn().mockResolvedValue(undefined) },
    syncQueue: { bulkPut: vi.fn().mockResolvedValue(undefined) },
  },
}));

vi.mock("@/lib/persistence/daily-aggregator", () => ({
  aggregateDailyMetrics: vi.fn().mockResolvedValue(undefined),
}));

function createMockSerialPort() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const readable = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const written: string[] = [];
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      written.push(new TextDecoder().decode(chunk));
    },
  });

  const port: SerialPort = {
    readable,
    writable,
    open: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  };

  return {
    port,
    written,
    pushLine: (str: string) => controller.enqueue(new TextEncoder().encode(str + "\n")),
    closeStream: () => controller.close(),
  };
}

describe("BLE Binary Protocol v2 Decoders", () => {
  it("decodes batched v2 raw PPG packet", () => {
    const buf = new ArrayBuffer(3 + 2 * 8);
    const view = new DataView(buf);
    view.setUint8(0, 2);
    view.setUint8(1, 7);
    view.setUint8(2, 2);
    view.setUint32(3, 64000, true);
    view.setUint32(7, 84000, true);
    view.setUint32(11, 64500, true);
    view.setUint32(15, 84500, true);

    const samples = decodeBlePpgBatch(view, "AVERA-V2-1AD8");
    expect(samples).toHaveLength(2);
    expect(samples[0].red).toBe(64000);
    expect(samples[0].infrared).toBe(84000);
    expect(samples[1].red).toBe(64500);
    expect(samples[1].infrared).toBe(84500);
    expect(samples[0].source).toBe("ble");
  });

  it("decodes batched v2 accelerometer packet in g units", () => {
    const buf = new ArrayBuffer(3 + 2 * 6);
    const view = new DataView(buf);
    view.setUint8(0, 2);
    view.setUint8(1, 1);
    view.setUint8(2, 2);
    view.setInt16(3, 120, true);
    view.setInt16(5, -45, true);
    view.setInt16(7, 998, true);
    view.setInt16(9, -50, true);
    view.setInt16(11, 20, true);
    view.setInt16(13, 1005, true);

    const samples = decodeBleAccelBatch(view, "AVERA-V2-1AD8");
    expect(samples).toHaveLength(2);
    expect(samples[0].accelX).toBeCloseTo(0.12, 3);
    expect(samples[0].accelY).toBeCloseTo(-0.045, 3);
    expect(samples[0].accelZ).toBeCloseTo(0.998, 3);
    expect(samples[1].accelZ).toBeCloseTo(1.005, 3);
  });

  it("rejects invalid v2 heart rate & SpO2 packets instead of fabricating values", () => {
    const hrBuf = new ArrayBuffer(6);
    const hrView = new DataView(hrBuf);
    hrView.setUint8(0, 0);
    hrView.setUint8(1, 15);
    hrView.setUint8(2, 1);
    hrView.setUint8(3, 0x00); // valid=0, finger=0
    hrView.setUint16(4, 0, true);

    const hrRes = decodeBleHeartRate(hrView, "AVERA-V2-1AD8");
    expect(hrRes.valid).toBe(false);
    expect(hrRes.fingerDetected).toBe(false);
    expect(hrRes.quality).toBe("poor");
    expect(hrRes.record).toBeUndefined();

    // Even if valid=1 flag is set, poor-quality HR packets must be rejected
    hrView.setUint8(0, 128);
    hrView.setUint8(1, 30);
    hrView.setUint8(2, 1); // QUALITY_POOR
    hrView.setUint8(3, 0x03); // valid=1, finger=1
    const poorHrRes = decodeBleHeartRate(hrView, "AVERA-V2-1AD8");
    expect(poorHrRes.valid).toBe(false);
    expect(poorHrRes.record).toBeUndefined();

    const spo2Buf = new ArrayBuffer(6);
    const spo2View = new DataView(spo2Buf);
    spo2View.setUint8(0, 0);
    spo2View.setUint8(1, 20);
    spo2View.setUint8(2, 0);
    spo2View.setUint8(3, 0x02); // valid=0, estimate=1
    spo2View.setUint16(4, 0, true);

    const spo2Res = decodeBleSpO2(spo2View, "AVERA-V2-1AD8");
    expect(spo2Res.valid).toBe(false);
    expect(spo2Res.record).toBeUndefined();
  });

  it("decodes valid v2 heart rate, PPI, SpO2, skin-contact temperature, and unavailable battery", () => {
    const hrBuf = new ArrayBuffer(6);
    const hrView = new DataView(hrBuf);
    hrView.setUint8(0, 68);
    hrView.setUint8(1, 88);
    hrView.setUint8(2, 4);
    hrView.setUint8(3, 0x03); // valid=1, finger=1
    hrView.setUint16(4, 882, true);

    const hr = decodeBleHeartRate(hrView, "AVERA-V2-1AD8");
    expect(hr.valid).toBe(true);
    expect(hr.record?.bpm).toBe(68);
    expect(hr.record?.quality).toBe("excellent");
    expect(hr.record?.confidence).toBeCloseTo(0.88, 2);

    const ppiBuf = new ArrayBuffer(3);
    const ppiView = new DataView(ppiBuf);
    ppiView.setUint16(0, 882, true);
    ppiView.setUint8(2, 0);
    const ppi = decodeBlePulseInterval(ppiView, "AVERA-V2-1AD8");
    expect(ppi?.intervalMs).toBe(882);
    expect(ppi?.artifactFlag).toBe(false);

    const spo2Buf = new ArrayBuffer(6);
    const spo2View = new DataView(spo2Buf);
    spo2View.setUint8(0, 98);
    spo2View.setUint8(1, 86);
    spo2View.setUint8(2, 3);
    spo2View.setUint8(3, 0x07); // valid + estimate + finger
    spo2View.setUint16(4, 520, true);
    const spo2 = decodeBleSpO2(spo2View, "AVERA-V2-1AD8");
    expect(spo2.valid).toBe(true);
    expect(spo2.record?.percent).toBe(98);
    expect(spo2.record?.isEstimate).toBe(true);

    const tempBuf = new ArrayBuffer(6);
    const tempView = new DataView(tempBuf);
    tempView.setFloat32(0, 33.42, true);
    tempView.setUint8(4, 1);
    tempView.setUint8(5, (3 << 1) | 1);
    const temp = decodeBleSkinTemp(tempView, "AVERA-V2-1AD8");
    expect(temp.valid).toBe(true);
    expect(temp.record?.celsius).toBe(33.4);
    expect(temp.record?.isEstimate).toBe(true);

    // Unavailable battery (no MAX17048) returns null
    const batBuf = new ArrayBuffer(5);
    const batView = new DataView(batBuf);
    batView.setUint8(0, 0);
    batView.setUint8(1, 0xff);
    expect(decodeBleBattery(batView)).toBeNull();
  });
});

describe("WebSerialAdapter Protocol v2 (AVERA-V2)", () => {
  beforeEach(() => {
    useMetricsStore.getState().clear();
    useDeviceStore.getState().setDeviceDiagnostics(null);
  });

  it("parses AVERA-V2 hello, telemetry, waveform, and clears invalid metrics cleanly", async () => {
    const { port, written, pushLine, closeStream } = createMockSerialPort();
    deviceManager.useSerial("auto", port);
    await deviceManager.connect();
    await deviceManager.startStreaming();

    expect(written.some((w) => w.includes('"cmd":"hello"'))).toBe(true);

    pushLine(
      JSON.stringify({
        protocol_version: "2.0",
        v: 2,
        type: "hello",
        device: "AVERA-V2-1AD8",
        firmware: "0.2.0",
        hardware: "XIAO-ESP32C3",
        uptime_ms: 1200,
      })
    );

    pushLine(
      JSON.stringify({
        protocol_version: "2.0",
        v: 2,
        type: "telemetry",
        device: {
          id: "AVERA-V2-1AD8",
          firmware_version: "0.2.0",
          hardware: "XIAO-ESP32C3",
          battery_percent: null,
          connection: "serial",
        },
        seq: 1,
        uptime_ms: 2000,
        sensors: {
          heart_rate: { value: 71, valid: true, quality: "good", confidence: 0.87, ppi_ms: 845 },
          spo2: { value: 98, valid: true, quality: "good", confidence: 0.84, is_estimate: true },
          temperature: { value: 33.2, unit: "celsius", valid: true, placement: "skin_contact_sensor" },
          accelerometer: {
            x: 0.1,
            y: -0.05,
            z: 9.81,
            unit: "m/s2",
            x_g: 0.01,
            y_g: -0.005,
            z_g: 1.0,
            steps: 18,
            activity: "light",
            moving: true,
          },
          ppg: { red: 62000, ir: 83000, finger_detected: true, signal_quality: "good" },
        },
        diagnostics: {
          max30102: "ok",
          adxl345: "ok",
          tmp117: "ok",
          max17048: "missing",
          i2c_errors: 0,
        },
      })
    );

    await new Promise((r) => setTimeout(r, 30));

    expect(useDeviceStore.getState().deviceInfo?.id).toBe("AVERA-V2-1AD8");
    expect(useDeviceStore.getState().deviceInfo?.protocolVersion).toBe("2.0");
    expect(useDeviceStore.getState().deviceDiagnostics?.sensors.max30102).toBe("ok");
    expect(useDeviceStore.getState().deviceDiagnostics?.sensors.max17048).toBe("missing");
    expect(useDeviceStore.getState().deviceState.battery).toBeNull();

    const m = useMetricsStore.getState();
    expect(m.liveHr).toBe(71);
    expect(m.liveSpO2).toBe(98);
    expect(m.liveSkinTemp).toBe(33.2);
    expect(m.liveSteps).toBe(18);
    expect(m.liveActivityLevel).toBe("light");
    expect(m.liveFingerDetected).toBe(true);

    // Send invalid reading packet (finger removed) -> clears live HR/SpO2 instead of faking 0
    pushLine(
      JSON.stringify({
        protocol_version: "2.0",
        v: 2,
        type: "telemetry",
        device: {
          id: "AVERA-V2-1AD8",
          firmware_version: "0.2.0",
          battery_percent: null,
        },
        seq: 2,
        uptime_ms: 3000,
        sensors: {
          heart_rate: { value: null, valid: false, quality: "invalid", confidence: 0 },
          spo2: { value: null, valid: false, quality: "invalid", confidence: 0 },
          temperature: { value: 33.2, valid: true },
          accelerometer: { x: 0, y: 0, z: 9.81, steps: 18, activity: "sedentary" },
          ppg: { red: 1200, ir: 1400, finger_detected: false, signal_quality: "invalid" },
        },
      })
    );

    await new Promise((r) => setTimeout(r, 30));
    expect(useMetricsStore.getState().liveHr).toBeNull();
    expect(useMetricsStore.getState().liveSpO2).toBeNull();
    expect(useMetricsStore.getState().liveFingerDetected).toBe(false);

    closeStream();
    await deviceManager.disconnect();
  });

  it("emits ppg_sample and imu_sample events from v2 waveform lines", async () => {
    const { port, pushLine, closeStream } = createMockSerialPort();
    const adapter = new WebSerialAdapter("AVERA-V2", port);
    const events: DeviceEvent[] = [];
    adapter.addEventListener((e) => events.push(e));

    await adapter.connect();
    await adapter.startStreaming();

    pushLine(
      JSON.stringify({
        v: 2,
        type: "waveform",
        device: "AVERA-V2-1AD8",
        uptime_ms: 5000,
        ppg_hz: 50,
        imu_hz: 50,
        ppg: [
          [60000, 80000],
          [60100, 80200],
        ],
        imu: [[10, -20, 1000]],
      })
    );

    await new Promise((r) => setTimeout(r, 20));
    const ppg = events.filter((e) => e.type === "ppg_sample");
    const imu = events.filter((e) => e.type === "imu_sample");
    expect(ppg).toHaveLength(2);
    expect(imu).toHaveLength(1);
    if (ppg[0].type === "ppg_sample") {
      expect(ppg[0].data.source).toBe("usb_serial");
      expect(ppg[0].data.infrared).toBe(80000);
    }
    if (imu[0].type === "imu_sample") {
      expect(imu[0].data.accelZ).toBeCloseTo(1.0, 3);
    }

    closeStream();
    await adapter.disconnect();
  });
});

describe("WifiAdapter", () => {
  it("normalizes host strings cleanly", () => {
    expect(normalizeWifiBaseUrl("192.168.1.55")).toBe("http://192.168.1.55");
    expect(normalizeWifiBaseUrl("http://avera-v2.local/")).toBe("http://avera-v2.local");
    expect(() => normalizeWifiBaseUrl("   ")).toThrow();
  });

  it("parses v2 telemetry payloads with wifi provenance", () => {
    const adapter = new WifiAdapter("192.168.1.55");
    const events: DeviceEvent[] = [];
    adapter.addEventListener((e) => events.push(e));

    adapter.processTelemetryPayload(
      JSON.stringify({
        protocol_version: "2.0",
        v: 2,
        type: "telemetry",
        device: { id: "AVERA-V2-1AD8", firmware_version: "0.2.0", battery_percent: 82 },
        seq: 3,
        uptime_ms: 9000,
        sensors: {
          heart_rate: { value: 64, valid: true, quality: "excellent", confidence: 0.94 },
          spo2: { value: 99, valid: true, quality: "good", confidence: 0.9 },
          temperature: { value: 33.5, valid: true },
          accelerometer: { x: 0, y: 0, z: 9.81, steps: 5, activity: "sedentary" },
        },
      })
    );

    const hr = events.find((e) => e.type === "heart_rate");
    expect(hr).toBeDefined();
    if (hr?.type === "heart_rate") {
      expect(hr.data.source).toBe("wifi");
      expect(hr.data.bpm).toBe(64);
    }
    const bat = events.find((e) => e.type === "battery");
    expect(bat).toBeDefined();
    if (bat?.type === "battery") {
      expect(bat.data?.percent).toBe(82);
    }
  });

  it("rejects out-of-range temperatures even when valid=true and rejects non-finite BLE temps or extreme accel", () => {
    const badTempBuf = new ArrayBuffer(6);
    const badTempView = new DataView(badTempBuf);
    badTempView.setFloat32(0, Number.POSITIVE_INFINITY, true);
    badTempView.setUint8(4, 1);
    expect(decodeBleSkinTemp(badTempView, "AVERA-V2-1ADA").valid).toBe(false);

    const adapter = new WifiAdapter("192.168.1.55");
    const events: DeviceEvent[] = [];
    adapter.addEventListener((e) => events.push(e));

    adapter.processTelemetryPayload(
      JSON.stringify({
        protocol_version: "2.0",
        v: 2,
        type: "telemetry",
        device: { id: "AVERA-V2-1ADA", firmware_version: "0.2.0", battery_percent: 80 },
        seq: 4,
        uptime_ms: 9500,
        sensors: {
          heart_rate: { value: 70, valid: true, quality: "good", confidence: 0.9 },
          spo2: { value: 98, valid: true, quality: "good", confidence: 0.9 },
          temperature: { value: 85.0, valid: true },
          accelerometer: { x: null, y: null, z: null, x_g: 999, y_g: 0, z_g: 1, steps: 0, activity: "sedentary" },
        },
      })
    );

    expect(events.some((e) => e.type === "skin_temperature")).toBe(false);
    expect(events.some((e) => e.type === "skin_temperature_invalid")).toBe(true);
    expect(events.some((e) => e.type === "imu_sample")).toBe(false);
  });
});
