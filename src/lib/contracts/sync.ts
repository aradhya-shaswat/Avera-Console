import { z } from "zod";
import { SignalQualitySchema } from "./measurement";
import { SleepStageEpochSchema } from "./sleep";
import { HrZoneSchema } from "./activity";
import {
  CLOUD_SYNC_ALLOWED_SOURCES,
  detectSimulatorOrigin,
  normalizeDataSource,
} from "./provenance";

export type SyncDirection = "upload" | "download";
export type SyncStatus = "pending" | "synced" | "conflict" | "error";

export const SYNCABLE_ENTITY_TYPES = [
  "heart_rate",
  "pulse_interval",
  "spo2",
  "skin_temperature",
  "temperature",
  "sleep_session",
  "activity_session",
  "daily_summary",
] as const;

export const LOCAL_ONLY_ENTITY_TYPES = [
  "ppg_sample",
  "imu_sample",
  "respiratory_rate",
] as const;

export const DataSourceSchema = z.enum([
  "simulator",
  "ble",
  "usb_serial",
  "wifi",
  "manual",
  "imported",
]);

export const CloudSyncDataSourceSchema = z.enum(CLOUD_SYNC_ALLOWED_SOURCES);
export const SIMULATOR_REJECT_REASON =
  "SIMULATOR_DATA_NOT_ALLOWED: Simulator-originated telemetry cannot be uploaded to cloud storage";

export const ActivityTypeEnum = z.enum([
  "rest",
  "walk",
  "run",
  "cycling",
  "swimming",
  "strength",
  "yoga",
  "hiit",
  "other",
]);

export const SyncRecordSchema = z.object({
  id: z.string().uuid(),
  entityType: z.enum([
    "heart_rate",
    "pulse_interval",
    "ppg_sample",
    "imu_sample",
    "spo2",
    "temperature",
    "skin_temperature",
    "respiratory_rate",
    "sleep_session",
    "activity_session",
    "daily_summary",
  ]),
  entityId: z.string().uuid(),
  direction: z.enum(["upload", "download"]),
  status: z.enum(["pending", "synced", "conflict", "error"]),
  localVersion: z.number().int(),
  remoteVersion: z.number().int().nullable(),
  createdAt: z.number(),
  syncedAt: z.number().nullable(),
  errorMessage: z.string().nullable(),
});

export type SyncRecord = z.infer<typeof SyncRecordSchema>;

export const SyncBatchRequestSchema = z.object({
  deviceId: z.string().trim().min(1),
  since: z.number().refine(Number.isFinite, "since must be finite").optional(),
  entities: z.array(
    z.object({
      type: SyncRecordSchema.shape.entityType,
      data: z.record(z.string(), z.unknown()),
      localVersion: z.number().int().min(1),
    })
  ),
});

export type SyncBatchRequest = z.infer<typeof SyncBatchRequestSchema>;

export const SyncBatchResponseSchema = z.object({
  accepted: z.array(z.string()),
  conflicts: z.array(
    z.object({
      entityId: z.string(),
      serverVersion: z.record(z.string(), z.unknown()),
    })
  ),
  rejected: z.array(z.object({ entityId: z.string(), reason: z.string() })),
  serverTime: z.number(),
});

export type SyncBatchResponse = z.infer<typeof SyncBatchResponseSchema>;

const ISO_DATETIME_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;

export function parseCanonicalTimestampMs(value: unknown): number | null {
  if (typeof value === "number") {
    if (Number.isFinite(value) && value > 0) {
      return Math.trunc(value);
    }
    return null;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!ISO_DATETIME_REGEX.test(trimmed)) {
      return null;
    }
    if (!isValidCalendarDate(trimmed.slice(0, 10))) {
      return null;
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  return null;
}

export function isValidCalendarDate(dateStr: unknown): dateStr is string {
  if (typeof dateStr !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return false;
  }
  const [year, month, day] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

const finiteNumber = z.number().refine(Number.isFinite, "Must be a finite number");

function resolveTimestampPair(
  primary: unknown,
  legacy: unknown,
  primaryName: string,
  legacyName: string
): { ok: true; value: number } | { ok: false; reason: string } {
  const hasPrimary = primary !== undefined && primary !== null;
  const hasLegacy = legacy !== undefined && legacy !== null;

  if (!hasPrimary && !hasLegacy) {
    return { ok: false, reason: `Missing required ${primaryName}` };
  }

  const primaryMs = hasPrimary ? parseCanonicalTimestampMs(primary) : null;
  if (hasPrimary && primaryMs === null) {
    return { ok: false, reason: `Invalid ${primaryName}: expected finite epoch ms or ISO-8601 datetime` };
  }

  const legacyMs = hasLegacy ? parseCanonicalTimestampMs(legacy) : null;
  if (hasLegacy && legacyMs === null) {
    return { ok: false, reason: `Invalid ${legacyName}: expected finite epoch ms or ISO-8601 datetime` };
  }

  if (primaryMs !== null && legacyMs !== null && Math.abs(primaryMs - legacyMs) > 0) {
    return { ok: false, reason: `Conflicting ${primaryName} and ${legacyName} timestamps` };
  }

  return { ok: true, value: (primaryMs ?? legacyMs)! };
}

function validateOptionalUnit(
  unit: unknown,
  allowed: string[],
  entityLabel: string
): string | null {
  if (unit === undefined || unit === null) return null;
  if (typeof unit !== "string") {
    return `Invalid ${entityLabel} unit`;
  }
  const normalized = unit.trim().toLowerCase();
  if (!allowed.includes(normalized)) {
    return `Unsupported ${entityLabel} unit "${unit}"; expected one of: ${allowed.join(", ")}`;
  }
  return null;
}

export type NormalizedHeartRateSync = {
  id: string;
  deviceId: string;
  timestamp: number;
  bpm: number;
  confidence: number | null;
  quality: z.infer<typeof SignalQualitySchema> | null;
  source: z.infer<typeof CloudSyncDataSourceSchema>;
  algorithmVersion: string | null;
};

export type NormalizedPulseIntervalSync = {
  id: string;
  deviceId: string;
  timestamp: number;
  intervalMs: number;
  rrIntervalMs: number | null;
  artifactFlag: boolean;
  source: z.infer<typeof CloudSyncDataSourceSchema>;
  algorithmVersion: string | null;
};

export type NormalizedSpO2Sync = {
  id: string;
  deviceId: string;
  timestamp: number;
  percent: number;
  confidence: number | null;
  quality: z.infer<typeof SignalQualitySchema> | null;
  isEstimate: boolean;
  source: z.infer<typeof CloudSyncDataSourceSchema>;
  algorithmVersion: string | null;
};

export type NormalizedSkinTemperatureSync = {
  id: string;
  deviceId: string;
  timestamp: number;
  celsius: number;
  deviationFromBaseline: number | null;
  isEstimate: boolean;
  quality: z.infer<typeof SignalQualitySchema> | null;
  source: z.infer<typeof CloudSyncDataSourceSchema>;
  algorithmVersion: string | null;
};

export type NormalizedSleepSessionSync = {
  id: string;
  deviceId: string;
  source: z.infer<typeof CloudSyncDataSourceSchema>;
  startMs: number;
  endMs: number;
  durationMinutes: number;
  inBedMinutes: number | null;
  awakeMinutes: number;
  lightMinutes: number;
  deepMinutes: number;
  remMinutes: number;
  cycles: number | null;
  stages: z.infer<typeof SleepStageEpochSchema>[];
  avgHrDuringSleep: number | null;
  avgHrvDuringSleep: number | null;
  respiratoryDisturbanceIndex: number | null;
  isEstimate: boolean;
  algorithmVersion: string | null;
};

export type NormalizedActivitySessionSync = {
  id: string;
  deviceId: string;
  source: z.infer<typeof CloudSyncDataSourceSchema>;
  type: z.infer<typeof ActivityTypeEnum>;
  startMs: number;
  endMs: number;
  durationMinutes: number;
  strain: number;
  avgHr: number | null;
  maxHr: number | null;
  hrZones: z.infer<typeof HrZoneSchema>[];
  kilojoules: number | null;
  algorithmVersion: string | null;
};

export type NormalizedDailySummarySync = {
  id: string;
  deviceId: string;
  date: string;
  recoveryScore: number | null;
  strain: number | null;
  activityIndex: number | null;
  stepCount: number | null;
  activeMinutes: number | null;
  restingHr: number | null;
  overnightHrv: number | null;
  overnightPrvRmssd: number | null;
  sleepDurationMinutes: number | null;
  avgSpO2: number | null;
  avgTemperatureDeviation: number | null;
  avgSkinTempCelsius: number | null;
  avgRespiratoryRate: number | null;
  algorithmVersion: string;
  generatedAt: number;
};

export type ParsedSyncEntity =
  | { type: "heart_rate"; data: NormalizedHeartRateSync }
  | { type: "pulse_interval"; data: NormalizedPulseIntervalSync }
  | { type: "spo2"; data: NormalizedSpO2Sync }
  | { type: "skin_temperature"; data: NormalizedSkinTemperatureSync }
  | { type: "sleep_session"; data: NormalizedSleepSessionSync }
  | { type: "activity_session"; data: NormalizedActivitySessionSync }
  | { type: "daily_summary"; data: NormalizedDailySummarySync };

export type ParseSyncEntityResult =
  | { ok: true; entityId: string; entity: ParsedSyncEntity }
  | { ok: false; entityId: string; reason: string };

const UuidSchema = z.string().uuid();
const DeviceIdSchema = z.string().trim().min(1).max(128);

const HeartRatePayloadSchema = z.object({
  id: UuidSchema,
  deviceId: DeviceIdSchema,
  bpm: finiteNumber.min(20).max(300),
  confidence: finiteNumber.min(0).max(1).nullable().optional(),
  quality: SignalQualitySchema.nullable().optional(),
  source: CloudSyncDataSourceSchema,
  algorithmVersion: z.string().trim().min(1).nullable().optional(),
});

const PulseIntervalPayloadSchema = z.object({
  id: UuidSchema,
  deviceId: DeviceIdSchema,
  intervalMs: finiteNumber.min(200).max(3000),
  rrIntervalMs: finiteNumber.min(200).max(3000).nullable().optional(),
  artifactFlag: z.boolean().optional(),
  source: CloudSyncDataSourceSchema,
  algorithmVersion: z.string().trim().min(1).nullable().optional(),
});

const SpO2PayloadSchema = z.object({
  id: UuidSchema,
  deviceId: DeviceIdSchema,
  percent: finiteNumber.min(70).max(100),
  confidence: finiteNumber.min(0).max(1).nullable().optional(),
  quality: SignalQualitySchema.nullable().optional(),
  isEstimate: z.boolean().optional(),
  source: CloudSyncDataSourceSchema,
  algorithmVersion: z.string().trim().min(1).nullable().optional(),
});

const SkinTempPayloadSchema = z.object({
  id: UuidSchema,
  deviceId: DeviceIdSchema,
  celsius: finiteNumber.min(20).max(42),
  deviationFromBaseline: finiteNumber.min(-20).max(20).nullable().optional(),
  isEstimate: z.boolean().optional(),
  quality: SignalQualitySchema.nullable().optional(),
  source: CloudSyncDataSourceSchema,
  algorithmVersion: z.string().trim().min(1).nullable().optional(),
});

const SleepSessionPayloadSchema = z.object({
  id: UuidSchema,
  deviceId: DeviceIdSchema,
  source: CloudSyncDataSourceSchema,
  durationMinutes: finiteNumber.min(0).max(2880),
  inBedMinutes: finiteNumber.min(0).max(2880).nullable().optional(),
  awakeMinutes: finiteNumber.min(0).max(2880),
  lightMinutes: finiteNumber.min(0).max(2880),
  deepMinutes: finiteNumber.min(0).max(2880),
  remMinutes: finiteNumber.min(0).max(2880),
  cycles: finiteNumber.int().min(0).max(30).nullable().optional(),
  stages: z.array(
    SleepStageEpochSchema.extend({
      startMs: finiteNumber.positive(),
      durationMs: finiteNumber.min(0),
      confidence: finiteNumber.min(0).max(1),
    })
  ),
  avgHrDuringSleep: finiteNumber.min(20).max(200).nullable().optional(),
  avgHrvDuringSleep: finiteNumber.min(0).max(500).nullable().optional(),
  respiratoryDisturbanceIndex: finiteNumber.min(0).max(200).nullable().optional(),
  isEstimate: z.boolean().optional(),
  algorithmVersion: z.string().trim().min(1).nullable().optional(),
});

const ActivitySessionPayloadSchema = z.object({
  id: UuidSchema,
  deviceId: DeviceIdSchema,
  source: CloudSyncDataSourceSchema,
  type: ActivityTypeEnum,
  durationMinutes: finiteNumber.min(0).max(2880),
  strain: finiteNumber.min(0).max(21),
  avgHr: finiteNumber.min(20).max(300).nullable().optional(),
  maxHr: finiteNumber.min(20).max(300).nullable().optional(),
  hrZones: z.array(
    HrZoneSchema.extend({
      durationMinutes: finiteNumber.min(0),
      minBpm: finiteNumber.min(20).max(300),
      maxBpm: finiteNumber.min(20).max(300),
    })
  ),
  kilojoules: finiteNumber.min(0).max(100000).nullable().optional(),
  algorithmVersion: z.string().trim().min(1).nullable().optional(),
});

const DailySummaryPayloadSchema = z.object({
  id: UuidSchema,
  deviceId: DeviceIdSchema,
  date: z.string().refine(isValidCalendarDate, "Invalid calendar date (expected YYYY-MM-DD)"),
  recoveryScore: finiteNumber.min(0).max(100).nullable().optional(),
  strain: finiteNumber.min(0).max(21).nullable().optional(),
  activityIndex: finiteNumber.min(0).max(100).nullable().optional(),
  stepCount: finiteNumber.int().min(0).max(500000).nullable().optional(),
  activeMinutes: finiteNumber.int().min(0).max(1440).nullable().optional(),
  restingHr: finiteNumber.min(20).max(200).nullable().optional(),
  overnightHrv: finiteNumber.min(0).max(500).nullable().optional(),
  overnightPrvRmssd: finiteNumber.min(0).max(500).nullable().optional(),
  sleepDurationMinutes: finiteNumber.min(0).max(1440).nullable().optional(),
  avgSpO2: finiteNumber.min(70).max(100).nullable().optional(),
  avgTemperatureDeviation: finiteNumber.min(-20).max(20).nullable().optional(),
  avgSkinTempCelsius: finiteNumber.min(20).max(42).nullable().optional(),
  avgRespiratoryRate: finiteNumber.min(4).max(60).nullable().optional(),
  algorithmVersion: z.string().trim().min(1),
});

function formatZodIssues(err: z.ZodError): string {
  return err.issues
    .map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "payload"}: ${issue.message}`)
    .join("; ");
}

export function parseSyncEntityPayload(
  input: { type: SyncRecord["entityType"]; data: Record<string, unknown> },
  fallbackDeviceId?: string
): ParseSyncEntityResult {
  const raw = input.data;
  const rawId = raw.id;
  const safeEntityId = typeof rawId === "string" && rawId.trim().length > 0 ? rawId : "unknown";

  if (!UuidSchema.safeParse(rawId).success) {
    return {
      ok: false,
      entityId: safeEntityId,
      reason: "Invalid or missing entity id (expected UUID)",
    };
  }
  const entityId = rawId as string;

  if (
    raw.deviceId !== undefined &&
    (typeof raw.deviceId !== "string" || raw.deviceId.trim().length === 0)
  ) {
    return {
      ok: false,
      entityId,
      reason: "Invalid deviceId: must be a non-empty string",
    };
  }

  const effectiveDeviceId =
    typeof raw.deviceId === "string" && raw.deviceId.trim().length > 0
      ? raw.deviceId.trim()
      : typeof fallbackDeviceId === "string" && fallbackDeviceId.trim().length > 0
      ? fallbackDeviceId.trim()
      : "";

  if (!effectiveDeviceId) {
    return {
      ok: false,
      entityId,
      reason: "Missing deviceId",
    };
  }

  // Enforce strict simulator-origin rejection before schema acceptance for all entity types.
  const simCheck = detectSimulatorOrigin({
    ...raw,
    deviceId: effectiveDeviceId,
  });
  if (simCheck.isSimulator) {
    return {
      ok: false,
      entityId,
      reason: SIMULATOR_REJECT_REASON,
    };
  }

  const normalizedSource =
    typeof raw.source === "string" ? normalizeDataSource(raw.source) : raw.source;

  const candidate = {
    ...raw,
    id: entityId,
    deviceId: effectiveDeviceId,
    ...(raw.source !== undefined ? { source: normalizedSource } : {}),
  };

  if (input.type === "heart_rate") {
    const unitErr = validateOptionalUnit(raw.unit, ["bpm"], "heart_rate");
    if (unitErr) return { ok: false, entityId, reason: unitErr };

    const ts = resolveTimestampPair(raw.timestamp, raw.recordedAt, "timestamp", "recordedAt");
    if (!ts.ok) return { ok: false, entityId, reason: ts.reason };

    const validated = HeartRatePayloadSchema.safeParse(candidate);
    if (!validated.success) {
      return { ok: false, entityId, reason: formatZodIssues(validated.error) };
    }

    const v = validated.data;
    return {
      ok: true,
      entityId,
      entity: {
        type: "heart_rate",
        data: {
          id: v.id,
          deviceId: v.deviceId,
          timestamp: ts.value,
          bpm: Math.round(v.bpm),
          confidence: v.confidence ?? null,
          quality: v.quality ?? null,
          source: v.source,
          algorithmVersion: v.algorithmVersion ?? null,
        },
      },
    };
  }

  if (input.type === "pulse_interval") {
    const unitErr = validateOptionalUnit(
      raw.unit,
      ["ms", "millisecond", "milliseconds"],
      "pulse_interval"
    );
    if (unitErr) return { ok: false, entityId, reason: unitErr };

    const ts = resolveTimestampPair(raw.timestamp, raw.recordedAt, "timestamp", "recordedAt");
    if (!ts.ok) return { ok: false, entityId, reason: ts.reason };

    const validated = PulseIntervalPayloadSchema.safeParse(candidate);
    if (!validated.success) {
      return { ok: false, entityId, reason: formatZodIssues(validated.error) };
    }

    const v = validated.data;
    return {
      ok: true,
      entityId,
      entity: {
        type: "pulse_interval",
        data: {
          id: v.id,
          deviceId: v.deviceId,
          timestamp: ts.value,
          intervalMs: Math.round(v.intervalMs),
          rrIntervalMs:
            v.rrIntervalMs !== undefined && v.rrIntervalMs !== null
              ? Math.round(v.rrIntervalMs)
              : null,
          artifactFlag: v.artifactFlag ?? false,
          source: v.source,
          algorithmVersion: v.algorithmVersion ?? null,
        },
      },
    };
  }

  if (input.type === "spo2") {
    const unitErr = validateOptionalUnit(raw.unit, ["%", "percent", "pct"], "spo2");
    if (unitErr) return { ok: false, entityId, reason: unitErr };

    const ts = resolveTimestampPair(raw.timestamp, raw.recordedAt, "timestamp", "recordedAt");
    if (!ts.ok) return { ok: false, entityId, reason: ts.reason };

    const validated = SpO2PayloadSchema.safeParse(candidate);
    if (!validated.success) {
      return { ok: false, entityId, reason: formatZodIssues(validated.error) };
    }

    const v = validated.data;
    return {
      ok: true,
      entityId,
      entity: {
        type: "spo2",
        data: {
          id: v.id,
          deviceId: v.deviceId,
          timestamp: ts.value,
          percent: v.percent,
          confidence: v.confidence ?? null,
          quality: v.quality ?? null,
          isEstimate: v.isEstimate ?? true,
          source: v.source,
          algorithmVersion: v.algorithmVersion ?? null,
        },
      },
    };
  }

  if (input.type === "skin_temperature" || input.type === "temperature") {
    const unitErr = validateOptionalUnit(
      raw.unit,
      ["celsius", "c", "°c"],
      "skin_temperature"
    );
    if (unitErr) return { ok: false, entityId, reason: unitErr };

    const ts = resolveTimestampPair(raw.timestamp, raw.recordedAt, "timestamp", "recordedAt");
    if (!ts.ok) return { ok: false, entityId, reason: ts.reason };

    const validated = SkinTempPayloadSchema.safeParse(candidate);
    if (!validated.success) {
      return { ok: false, entityId, reason: formatZodIssues(validated.error) };
    }

    const v = validated.data;
    return {
      ok: true,
      entityId,
      entity: {
        type: "skin_temperature",
        data: {
          id: v.id,
          deviceId: v.deviceId,
          timestamp: ts.value,
          celsius: v.celsius,
          deviationFromBaseline: v.deviationFromBaseline ?? null,
          isEstimate: v.isEstimate ?? true,
          quality: v.quality ?? null,
          source: v.source,
          algorithmVersion: v.algorithmVersion ?? null,
        },
      },
    };
  }

  if (input.type === "sleep_session") {
    const startTs = resolveTimestampPair(raw.startMs, raw.startAt, "startMs", "startAt");
    if (!startTs.ok) return { ok: false, entityId, reason: startTs.reason };

    const endTs = resolveTimestampPair(raw.endMs, raw.endAt, "endMs", "endAt");
    if (!endTs.ok) return { ok: false, entityId, reason: endTs.reason };

    if (endTs.value < startTs.value) {
      return { ok: false, entityId, reason: "Invalid sleep_session range: endMs precedes startMs" };
    }

    const validated = SleepSessionPayloadSchema.safeParse(candidate);
    if (!validated.success) {
      return { ok: false, entityId, reason: formatZodIssues(validated.error) };
    }

    const v = validated.data;
    return {
      ok: true,
      entityId,
      entity: {
        type: "sleep_session",
        data: {
          id: v.id,
          deviceId: v.deviceId,
          source: v.source,
          startMs: startTs.value,
          endMs: endTs.value,
          durationMinutes: Math.round(v.durationMinutes),
          inBedMinutes:
            v.inBedMinutes !== undefined && v.inBedMinutes !== null
              ? Math.round(v.inBedMinutes)
              : null,
          awakeMinutes: Math.round(v.awakeMinutes),
          lightMinutes: Math.round(v.lightMinutes),
          deepMinutes: Math.round(v.deepMinutes),
          remMinutes: Math.round(v.remMinutes),
          cycles: v.cycles ?? null,
          stages: v.stages,
          avgHrDuringSleep: v.avgHrDuringSleep ?? null,
          avgHrvDuringSleep: v.avgHrvDuringSleep ?? null,
          respiratoryDisturbanceIndex: v.respiratoryDisturbanceIndex ?? null,
          isEstimate: v.isEstimate ?? false,
          algorithmVersion: v.algorithmVersion ?? null,
        },
      },
    };
  }

  if (input.type === "activity_session") {
    const startTs = resolveTimestampPair(raw.startMs, raw.startAt, "startMs", "startAt");
    if (!startTs.ok) return { ok: false, entityId, reason: startTs.reason };

    const endTs = resolveTimestampPair(raw.endMs, raw.endAt, "endMs", "endAt");
    if (!endTs.ok) return { ok: false, entityId, reason: endTs.reason };

    if (endTs.value < startTs.value) {
      return {
        ok: false,
        entityId,
        reason: "Invalid activity_session range: endMs precedes startMs",
      };
    }

    const validated = ActivitySessionPayloadSchema.safeParse(candidate);
    if (!validated.success) {
      return { ok: false, entityId, reason: formatZodIssues(validated.error) };
    }

    const v = validated.data;
    if (
      v.avgHr !== undefined &&
      v.avgHr !== null &&
      v.maxHr !== undefined &&
      v.maxHr !== null &&
      v.maxHr < v.avgHr
    ) {
      return {
        ok: false,
        entityId,
        reason: "Invalid activity_session heart rate bounds: maxHr cannot be less than avgHr",
      };
    }

    return {
      ok: true,
      entityId,
      entity: {
        type: "activity_session",
        data: {
          id: v.id,
          deviceId: v.deviceId,
          source: v.source,
          type: v.type,
          startMs: startTs.value,
          endMs: endTs.value,
          durationMinutes: Math.round(v.durationMinutes),
          strain: v.strain,
          avgHr:
            v.avgHr !== undefined && v.avgHr !== null ? Math.round(v.avgHr) : null,
          maxHr:
            v.maxHr !== undefined && v.maxHr !== null ? Math.round(v.maxHr) : null,
          hrZones: v.hrZones,
          kilojoules: v.kilojoules ?? null,
          algorithmVersion: v.algorithmVersion ?? null,
        },
      },
    };
  }

  if (input.type === "daily_summary") {
    const genTs = parseCanonicalTimestampMs(raw.generatedAt);
    if (genTs === null) {
      return {
        ok: false,
        entityId,
        reason: "Missing or invalid generatedAt timestamp",
      };
    }

    const validated = DailySummaryPayloadSchema.safeParse(candidate);
    if (!validated.success) {
      return { ok: false, entityId, reason: formatZodIssues(validated.error) };
    }

    const v = validated.data;
    return {
      ok: true,
      entityId,
      entity: {
        type: "daily_summary",
        data: {
          id: v.id,
          deviceId: v.deviceId,
          date: v.date,
          recoveryScore:
            v.recoveryScore !== undefined && v.recoveryScore !== null
              ? Math.round(v.recoveryScore)
              : null,
          strain: v.strain ?? null,
          activityIndex:
            v.activityIndex !== undefined && v.activityIndex !== null
              ? v.activityIndex
              : v.strain !== undefined && v.strain !== null
              ? (v.strain / 21) * 100
              : null,
          stepCount: v.stepCount ?? null,
          activeMinutes: v.activeMinutes ?? null,
          restingHr:
            v.restingHr !== undefined && v.restingHr !== null
              ? Math.round(v.restingHr)
              : null,
          overnightHrv: v.overnightHrv ?? null,
          overnightPrvRmssd:
            v.overnightPrvRmssd !== undefined && v.overnightPrvRmssd !== null
              ? v.overnightPrvRmssd
              : v.overnightHrv ?? null,
          sleepDurationMinutes:
            v.sleepDurationMinutes !== undefined && v.sleepDurationMinutes !== null
              ? Math.round(v.sleepDurationMinutes)
              : null,
          avgSpO2: v.avgSpO2 ?? null,
          avgTemperatureDeviation: v.avgTemperatureDeviation ?? null,
          avgSkinTempCelsius: v.avgSkinTempCelsius ?? null,
          avgRespiratoryRate: v.avgRespiratoryRate ?? null,
          algorithmVersion: v.algorithmVersion,
          generatedAt: genTs,
        },
      },
    };
  }

  return {
    ok: false,
    entityId,
    reason: `Unsupported sync entity type: ${input.type}`,
  };
}

export function serializeSyncEntityPayload(
  entityType: SyncRecord["entityType"],
  record: Record<string, unknown>,
  fallbackDeviceId?: string
): { ok: true; type: ParsedSyncEntity["type"]; data: Record<string, unknown> } | { ok: false; entityId: string; reason: string } {
  const parsed = parseSyncEntityPayload(
    { type: entityType, data: record },
    fallbackDeviceId
  );
  if (!parsed.ok) {
    return parsed;
  }

  if (parsed.entity.type === "skin_temperature") {
    return {
      ok: true,
      type: "skin_temperature",
      data: { ...parsed.entity.data, unit: "celsius" },
    };
  }
  if (parsed.entity.type === "spo2") {
    return {
      ok: true,
      type: "spo2",
      data: { ...parsed.entity.data, unit: "%" },
    };
  }

  return {
    ok: true,
    type: parsed.entity.type,
    data: parsed.entity.data as Record<string, unknown>,
  };
}
