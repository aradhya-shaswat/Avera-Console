import { z } from "zod";

export type ConnectionState =
  | "disconnected"
  | "scanning"
  | "connecting"
  | "connected"
  | "error";

export const DeviceInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  model: z.string().optional(),
  firmwareVersion: z.string().optional(),
  hardwareVersion: z.string().optional(),
  protocolVersion: z.string().optional(),
  serialNumber: z.string().optional(),
  manufacturer: z.string().optional(),
});

export type DeviceInfo = z.infer<typeof DeviceInfoSchema>;

export const SensorHealthStatusSchema = z.enum([
  "ok",
  "error",
  "missing",
  "recovering",
]);

export type SensorHealthStatus = z.infer<typeof SensorHealthStatusSchema>;

export const DeviceDiagnosticsSchema = z.object({
  protocolVersion: z.string().default("2.0"),
  firmwareVersion: z.string().optional(),
  hardware: z.string().optional(),
  uptimeMs: z.number().nonnegative(),
  sensors: z.object({
    max30102: SensorHealthStatusSchema,
    adxl345: SensorHealthStatusSchema,
    tmp117: SensorHealthStatusSchema,
    max17048: SensorHealthStatusSchema,
  }),
  i2cErrors: z.number().int().nonnegative(),
  fingerDetected: z.boolean(),
  stepCount: z.number().int().nonnegative(),
  activityLevel: z.enum(["sedentary", "light", "moderate", "vigorous"]),
  wifiEnabled: z.boolean().optional(),
  wifiConnected: z.boolean().optional(),
  wifiIp: z.string().optional(),
  wifiRssi: z.number().optional(),
});

export type DeviceDiagnostics = z.infer<typeof DeviceDiagnosticsSchema>;

export interface DeviceRuntimeConfig {
  ppg_hz?: number;
  accel_hz?: number;
  temp_ms?: number;
  led_amp?: number;
  raw_ppg?: boolean;
  raw_imu?: boolean;
  serial_raw?: boolean;
  wifi_enabled?: boolean;
  wifi_ssid?: string;
  wifi_pass_set?: boolean;
}

export const BatteryStatusSchema = z.object({
  percent: z.number().min(0).max(100),
  isCharging: z.boolean(),
  estimatedMinutesRemaining: z.number().optional(),
  measuredAt: z.number(),
});

export type BatteryStatus = z.infer<typeof BatteryStatusSchema>;

export const DeviceStateSchema = z.object({
  deviceId: z.string(),
  connectionState: z.enum([
    "disconnected",
    "scanning",
    "connecting",
    "connected",
    "error",
  ]),
  battery: BatteryStatusSchema.nullable(),
  lastSyncAt: z.number().nullable(),
  isSimulated: z.boolean(),
  errorMessage: z.string().nullable(),
  transport: z.enum(["simulator", "ble", "serial", "wifi"]).nullable().optional(),
});

export type DeviceState = z.infer<typeof DeviceStateSchema>;

