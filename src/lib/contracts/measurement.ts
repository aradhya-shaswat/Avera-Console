import { z } from "zod";

export type DataSource =
  | "simulator"
  | "ble"
  | "usb_serial"
  | "wifi"
  | "manual"
  | "imported";
export type SignalQuality = "excellent" | "good" | "fair" | "poor" | "invalid";
export type AlgorithmVersion = string;

export const SignalQualitySchema = z.enum([
  "excellent",
  "good",
  "fair",
  "poor",
  "invalid",
]);

export const BaseRecordSchema = z.object({
  id: z.string().uuid(),
  timestamp: z.number(),
  deviceId: z.string(),
  source: z.enum(["simulator", "ble", "usb_serial", "wifi", "manual", "imported"]),
  algorithmVersion: z.string().optional(),
  quality: SignalQualitySchema.optional(),
});

export type BaseRecord = z.infer<typeof BaseRecordSchema>;

export const HeartRateRecordSchema = BaseRecordSchema.extend({
  bpm: z.number().min(20).max(300),
  confidence: z.number().min(0).max(1).optional(),
});

export type HeartRateRecord = z.infer<typeof HeartRateRecordSchema>;

export const PulseIntervalRecordSchema = BaseRecordSchema.extend({
  intervalMs: z.number().min(200).max(3000),
  rrIntervalMs: z.number().min(200).max(3000).optional(),
  artifactFlag: z.boolean().default(false),
});

export type PulseIntervalRecord = z.infer<typeof PulseIntervalRecordSchema>;

export const PpgSampleSchema = BaseRecordSchema.extend({
  green: z.number(),
  red: z.number().optional(),
  infrared: z.number().optional(),
  sampleRateHz: z.number(),
});

export type PpgSample = z.infer<typeof PpgSampleSchema>;

// ADXL345 3-axis accelerometer sample (50 Hz).
export const ImuSampleSchema = BaseRecordSchema.extend({
  accelX: z.number(),
  accelY: z.number(),
  accelZ: z.number(),
  sampleRateHz: z.number(),
});

export type ImuSample = z.infer<typeof ImuSampleSchema>;

export const SpO2RecordSchema = BaseRecordSchema.extend({
  percent: z.number().min(70).max(100),
  confidence: z.number().min(0).max(1).optional(),
  isEstimate: z.boolean().default(true),
});

export type SpO2Record = z.infer<typeof SpO2RecordSchema>;

export const SkinTemperatureRecordSchema = BaseRecordSchema.extend({
  // Upper-arm skin temperature in Celsius
  celsius: z.number().min(20).max(42),
  deviationFromBaseline: z.number().optional(),
  isEstimate: z.boolean().default(true),
  skinTempBaseline: z.number().optional(),
});

export type SkinTemperatureRecord = z.infer<typeof SkinTemperatureRecordSchema>;

/** @deprecated use SkinTemperatureRecordSchema */
export const TemperatureRecordSchema = SkinTemperatureRecordSchema;
/** @deprecated use SkinTemperatureRecord */
export type TemperatureRecord = SkinTemperatureRecord;

export const AmbientTemperatureRecordSchema = BaseRecordSchema.extend({
  source: z.literal("serial"),
  celsius: z.number().min(0).max(50),
  sensor: z.string().optional(),
});

export type AmbientTemperatureRecord = z.infer<typeof AmbientTemperatureRecordSchema>;

export function getAmbientTemperatureCelsius(record: AmbientTemperatureRecord): number {
  return record.celsius;
}

export const RespiratoryRateRecordSchema = BaseRecordSchema.extend({
  breathsPerMinute: z.number().min(4).max(60),
  isEstimate: z.boolean().default(true),
});

export type RespiratoryRateRecord = z.infer<typeof RespiratoryRateRecordSchema>;

// Optical PRV computed from MAX30102 pulse intervals (PPI).
export const PrvMetricsSchema = z.object({
  rmssd: z.number().min(0),
  sdnn: z.number().min(0).optional(),
  pnn50: z.number().min(0).max(100).optional(),
  sampleCount: z.number().int().min(0),
  algorithmVersion: z.string(),
  windowStartMs: z.number(),
  windowEndMs: z.number(),
  source: z.enum(["simulator", "ble", "usb_serial", "wifi", "manual", "imported"]),
});

export type PrvMetrics = z.infer<typeof PrvMetricsSchema>;

/** @deprecated use PrvMetricsSchema */
export const HrvMetricsSchema = PrvMetricsSchema;
/** @deprecated use PrvMetrics */
export type HrvMetrics = PrvMetrics;

export const DailySummarySchema = z.object({
  id: z.string().uuid().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  deviceId: z.string(),
  recoveryScore: z.number().min(0).max(100).nullable(),
  strain: z.number().min(0).max(21).nullable().optional(),
  activityIndex: z.number().min(0).max(100).nullable().optional(),
  stepCount: z.number().int().min(0).nullable().optional(),
  activeMinutes: z.number().int().min(0).nullable().optional(),
  restingHr: z.number().min(20).max(200).nullable(),
  overnightHrv: z.number().min(0).nullable().optional(),
  overnightPrvRmssd: z.number().min(0).nullable().optional(),
  sleepDurationMinutes: z.number().min(0).nullable(),
  avgSpO2: z.number().min(70).max(100).nullable(),
  avgTemperatureDeviation: z.number().nullable(),
  avgSkinTempCelsius: z.number().nullable().optional(),
  avgRespiratoryRate: z.number().min(4).max(60).nullable().optional(),
  algorithmVersion: z.string(),
  generatedAt: z.number(),
  source: z
    .enum(["simulator", "ble", "usb_serial", "wifi", "manual", "imported"])
    .optional(),
  isSimulated: z.boolean().optional(),
});

export type DailySummary = z.infer<typeof DailySummarySchema>;

