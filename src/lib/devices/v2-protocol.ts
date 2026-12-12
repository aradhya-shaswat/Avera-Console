import { z } from "zod";
import type { DeviceEvent } from "./types";
import type { DataSource, SignalQuality } from "@/lib/contracts/measurement";
import type { DeviceDiagnostics, SensorHealthStatus } from "@/lib/contracts/device";
import { generateId } from "@/lib/utils";

const SKIN_TEMP_BASELINE_C = 33.0;

export const SignalQualityV2Schema = z.enum([
  "excellent",
  "good",
  "fair",
  "poor",
  "invalid",
]);

export const SensorHealthV2Schema = z.enum([
  "ok",
  "error",
  "missing",
  "recovering",
]);

export const WireV2HelloSchema = z.object({
  v: z.literal(2),
  type: z.literal("hello"),
  protocol_version: z.string().optional(),
  device: z.string().min(1),
  firmware: z.string().min(1),
  hardware: z.string().optional(),
  uptime_ms: z.number().nonnegative().optional(),
});

export const WireV2TelemetrySchema = z.object({
  protocol_version: z.string().optional(),
  v: z.literal(2),
  type: z.literal("telemetry"),
  device: z.object({
    id: z.string().min(1),
    firmware_version: z.string().optional(),
    hardware: z.string().optional(),
    battery_percent: z.number().min(0).max(100).nullable().optional(),
    connection: z.string().optional(),
  }),
  seq: z.number().int().nonnegative(),
  uptime_ms: z.number().nonnegative(),
  sensors: z.object({
    heart_rate: z.object({
      value: z.number().nullable(),
      valid: z.boolean(),
      quality: SignalQualityV2Schema.optional(),
      confidence: z.number().min(0).max(1).optional(),
      ppi_ms: z.number().nonnegative().optional(),
    }),
    spo2: z.object({
      value: z.number().nullable(),
      valid: z.boolean(),
      quality: SignalQualityV2Schema.optional(),
      confidence: z.number().min(0).max(1).optional(),
      is_estimate: z.boolean().optional(),
    }),
    temperature: z.object({
      value: z.number().nullable(),
      unit: z.string().optional(),
      valid: z.boolean(),
      placement: z.string().optional(),
    }),
    accelerometer: z.object({
      x: z.number().nullable(),
      y: z.number().nullable(),
      z: z.number().nullable(),
      unit: z.string().optional(),
      x_g: z.number().nullable().optional(),
      y_g: z.number().nullable().optional(),
      z_g: z.number().nullable().optional(),
      steps: z.number().int().nonnegative().optional(),
      activity: z.enum(["sedentary", "light", "moderate", "vigorous"]).optional(),
      moving: z.boolean().optional(),
    }),
    ppg: z
      .object({
        red: z.number().nonnegative(),
        ir: z.number().nonnegative(),
        finger_detected: z.boolean(),
        signal_quality: SignalQualityV2Schema.optional(),
      })
      .optional(),
  }),
  diagnostics: z
    .object({
      max30102: SensorHealthV2Schema,
      adxl345: SensorHealthV2Schema,
      tmp117: SensorHealthV2Schema,
      max17048: SensorHealthV2Schema,
      i2c_errors: z.number().int().nonnegative(),
    })
    .optional(),
  timestamp_ms: z.number().optional(),
});

export type WireV2Telemetry = z.infer<typeof WireV2TelemetrySchema>;

export const WireV2WaveformSchema = z.object({
  v: z.literal(2),
  type: z.literal("waveform"),
  device: z.string().min(1),
  uptime_ms: z.number().nonnegative(),
  ppg_hz: z.number().positive().optional(),
  imu_hz: z.number().positive().optional(),
  ppg: z.array(z.tuple([z.number(), z.number()])).optional(),
  imu: z.array(z.tuple([z.number(), z.number(), z.number()])).optional(),
});

export const WireV2StatusSchema = z.object({
  v: z.literal(2),
  type: z.literal("status").optional(),
  protocol_version: z.string().optional(),
  device_id: z.string().optional(),
  id: z.string().optional(),
  firmware_version: z.string().optional(),
  fw: z.string().optional(),
  hardware: z.string().optional(),
  uptime_ms: z.number().optional(),
  up: z.number().optional(),
  battery_percent: z.number().nullable().optional(),
  bat: z.number().nullable().optional(),
  sensors: z
    .object({
      max30102: SensorHealthV2Schema,
      adxl345: SensorHealthV2Schema,
      tmp117: SensorHealthV2Schema,
      max17048: SensorHealthV2Schema,
    })
    .optional(),
  max: SensorHealthV2Schema.optional(),
  adx: SensorHealthV2Schema.optional(),
  tmp: SensorHealthV2Schema.optional(),
  fg: SensorHealthV2Schema.optional(),
  i2c_errors: z.number().optional(),
  i2c: z.number().optional(),
  finger_detected: z.boolean().optional(),
  fng: z.boolean().optional(),
  steps: z.number().optional(),
  stp: z.number().optional(),
  activity: z.enum(["sedentary", "light", "moderate", "vigorous"]).optional(),
  act: z.enum(["sedentary", "light", "moderate", "vigorous"]).optional(),
  wifi: z
    .union([
      z.boolean(),
      z.object({
        enabled: z.boolean(),
        connected: z.boolean(),
        ip: z.string(),
        rssi: z.number(),
      }),
    ])
    .optional(),
  ip: z.string().optional(),
});

export const WireV2SensorErrorSchema = z.object({
  v: z.literal(2),
  type: z.literal("sensor_error"),
  device: z.string().min(1),
  sensor: z.string().min(1),
  code: z.string().min(1),
  uptime_ms: z.number().nonnegative(),
});

export function mapV2TelemetryToEvents(
  payload: WireV2Telemetry,
  source: DataSource
): DeviceEvent[] {
  const events: DeviceEvent[] = [];
  const now = Date.now();
  const deviceId = payload.device.id;

  // Battery: only emit valid battery when non-null (never fake)
  if (
    payload.device.battery_percent !== undefined &&
    payload.device.battery_percent !== null
  ) {
    events.push({
      type: "battery",
      data: {
        percent: Math.round(payload.device.battery_percent),
        isCharging: false,
        measuredAt: now,
      },
    });
  } else if (payload.device.battery_percent === null) {
    events.push({ type: "battery", data: null });
  }

  const hr = payload.sensors.heart_rate;
  const fingerDetected = payload.sensors.ppg?.finger_detected ?? hr.valid;
  const hrQuality: SignalQuality = hr.quality ?? (hr.valid ? "good" : "invalid");

  if (
    hr.valid &&
    hr.value !== null &&
    hr.value >= 20 &&
    hr.value <= 300 &&
    hrQuality !== "poor" &&
    hrQuality !== "invalid"
  ) {
    events.push({
      type: "heart_rate",
      data: {
        id: generateId(),
        timestamp: now,
        deviceId,
        source,
        bpm: Math.round(hr.value),
        confidence: hr.confidence,
        quality: hrQuality,
      },
    });
    if (hr.ppi_ms && hr.ppi_ms >= 200 && hr.ppi_ms <= 3000) {
      events.push({
        type: "pulse_interval",
        data: {
          id: generateId(),
          timestamp: now,
          deviceId,
          source,
          intervalMs: Math.round(hr.ppi_ms),
          rrIntervalMs: Math.round(hr.ppi_ms),
          artifactFlag: false,
        },
      });
    }
  } else {
    events.push({
      type: "heart_rate_invalid",
      data: {
        quality: hrQuality,
        fingerDetected,
        confidence: hr.confidence,
      },
    });
  }

  const spo2 = payload.sensors.spo2;
  const spo2Quality: SignalQuality = spo2.quality ?? (spo2.valid ? "good" : "invalid");
  if (spo2.valid && spo2.value !== null && spo2.value >= 70 && spo2.value <= 100) {
    events.push({
      type: "spo2",
      data: {
        id: generateId(),
        timestamp: now,
        deviceId,
        source,
        percent: Math.round(spo2.value),
        confidence: spo2.confidence,
        isEstimate: spo2.is_estimate ?? true,
        quality: spo2Quality,
      },
    });
  } else {
    events.push({
      type: "spo2_invalid",
      data: {
        quality: spo2Quality,
        fingerDetected,
        confidence: spo2.confidence,
      },
    });
  }

  const temp = payload.sensors.temperature;
  if (
    temp.valid &&
    temp.value !== null &&
    Number.isFinite(temp.value) &&
    temp.value >= 20 &&
    temp.value <= 42
  ) {
    const celsius = Math.round(temp.value * 10) / 10;
    events.push({
      type: "skin_temperature",
      data: {
        id: generateId(),
        timestamp: now,
        deviceId,
        source,
        celsius,
        deviationFromBaseline: Math.round((celsius - SKIN_TEMP_BASELINE_C) * 10) / 10,
        skinTempBaseline: SKIN_TEMP_BASELINE_C,
        isEstimate: true, // Sensor/skin-contact temperature, not core body temperature
        quality: "good",
      },
    });
  } else {
    events.push({
      type: "skin_temperature_invalid",
      data: { sensor: "TMP117" },
    });
  }

  // ADXL345 Accelerometer (convert m/s2 to g if x_g omitted)
  const acc = payload.sensors.accelerometer;
  const xG = acc.x_g ?? (acc.x !== null ? acc.x / 9.80665 : null);
  const yG = acc.y_g ?? (acc.y !== null ? acc.y / 9.80665 : null);
  const zG = acc.z_g ?? (acc.z !== null ? acc.z / 9.80665 : null);
  if (
    xG !== null &&
    yG !== null &&
    zG !== null &&
    Number.isFinite(xG) &&
    Number.isFinite(yG) &&
    Number.isFinite(zG) &&
    Math.abs(xG) <= 32 &&
    Math.abs(yG) <= 32 &&
    Math.abs(zG) <= 32
  ) {
    events.push({
      type: "imu_sample",
      data: {
        id: generateId(),
        timestamp: now,
        deviceId,
        source,
        accelX: xG,
        accelY: yG,
        accelZ: zG,
        sampleRateHz: 50,
      },
    });
  }

  if (payload.diagnostics) {
    const diag: DeviceDiagnostics = {
      protocolVersion: payload.protocol_version ?? "2.0",
      firmwareVersion: payload.device.firmware_version,
      hardware: payload.device.hardware,
      uptimeMs: payload.uptime_ms,
      sensors: {
        max30102: payload.diagnostics.max30102,
        adxl345: payload.diagnostics.adxl345,
        tmp117: payload.diagnostics.tmp117,
        max17048: payload.diagnostics.max17048,
      },
      i2cErrors: payload.diagnostics.i2c_errors,
      fingerDetected,
      stepCount: acc.steps ?? 0,
      activityLevel: acc.activity ?? "sedentary",
    };
    events.push({ type: "device_status", data: diag });
  }

  return events;
}

export function mapV2StatusToDiagnostics(raw: z.infer<typeof WireV2StatusSchema>): DeviceDiagnostics {
  const sensors = raw.sensors ?? {
    max30102: (raw.max ?? "missing") as SensorHealthStatus,
    adxl345: (raw.adx ?? "missing") as SensorHealthStatus,
    tmp117: (raw.tmp ?? "missing") as SensorHealthStatus,
    max17048: (raw.fg ?? "missing") as SensorHealthStatus,
  };

  const wifiObj = typeof raw.wifi === "object" && raw.wifi !== null ? raw.wifi : null;

  return {
    protocolVersion: raw.protocol_version ?? "2.0",
    firmwareVersion: raw.firmware_version ?? raw.fw,
    hardware: raw.hardware,
    uptimeMs: raw.uptime_ms ?? raw.up ?? 0,
    sensors,
    i2cErrors: raw.i2c_errors ?? raw.i2c ?? 0,
    fingerDetected: raw.finger_detected ?? raw.fng ?? false,
    stepCount: raw.steps ?? raw.stp ?? 0,
    activityLevel: raw.activity ?? raw.act ?? "sedentary",
    wifiEnabled: wifiObj ? wifiObj.enabled : typeof raw.wifi === "boolean" ? raw.wifi : undefined,
    wifiConnected: wifiObj ? wifiObj.connected : typeof raw.wifi === "boolean" ? raw.wifi : undefined,
    wifiIp: wifiObj ? wifiObj.ip : raw.ip,
    wifiRssi: wifiObj ? wifiObj.rssi : undefined,
  };
}
