import { db } from "@/lib/db/client/dexie";
import type {
  HeartRateRecord,
  PulseIntervalRecord,
  SkinTemperatureRecord,
  AmbientTemperatureRecord,
  SpO2Record,
  ImuSample,
  DailySummary,
} from "@/lib/contracts/measurement";
import type { SleepSession } from "@/lib/contracts/sleep";
import type { ActivitySession } from "@/lib/contracts/activity";
import { isValidCalendarDate } from "@/lib/contracts/sync";
import { localDateString } from "@/lib/utils";

export interface TelemetryDatasets {
  heartRate: HeartRateRecord[];
  pulseIntervals: PulseIntervalRecord[];
  skinTemperature: SkinTemperatureRecord[];
  ambientTemperature: AmbientTemperatureRecord[];
  spO2: SpO2Record[];
  imuSamples: ImuSample[];
  dailySummaries: DailySummary[];
  sleepSessions: SleepSession[];
  activitySessions: ActivitySession[];
}

export interface ExportFilterOptions {
  includeSimulator?: boolean;
  deviceId?: string | null;
}

export interface ExportMetadata {
  exportedAt: string;
  application: string;
  schemaVersion: string;
  includeSimulator: boolean;
  deviceFilter: string | null;
  devicesIncluded: string[];
  sourcesIncluded: string[];
  containsSimulatorData: boolean;
  dataTypesIncluded: string[];
  dateRange: {
    earliestIso: string | null;
    latestIso: string | null;
  };
  recordCounts: Record<string, number>;
  totalExportedRecords: number;
  skippedCorruptRecords: number;
}

export interface AthleteExportContext {
  name?: string | null;
  username?: string | null;
  email?: string | null;
  baselines?: {
    age?: number | null;
    weightKg?: number | null;
    maxHeartRateBpm?: number | null;
    sleepGoalHours?: number | null;
  };
}

export interface TelemetryJsonArchive {
  metadata: ExportMetadata;
  athlete: {
    name: string | null;
    username: string | null;
    email: string | null;
    baselines: {
      age: number | null;
      weightKg: number | null;
      maxHeartRateBpm: number | null;
      sleepGoalHours: number | null;
    };
  };
  dailySummaries: (DailySummary & {
    measurementKind: "derived";
    isSimulated: boolean;
  })[];
  sessions: {
    sleepSessions: (SleepSession & {
      measurementKind: "derived";
      isSimulated: boolean;
    })[];
    activitySessions: (ActivitySession & {
      measurementKind: "derived";
      isSimulated: boolean;
    })[];
  };
  measurements: {
    heartRate: (HeartRateRecord & { unit: "bpm"; measurementKind: "measured"; isSimulated: boolean })[];
    spO2: (SpO2Record & { unit: "%"; measurementKind: "measured_or_estimated"; isSimulated: boolean })[];
    pulseIntervals: (PulseIntervalRecord & { unit: "ms"; measurementKind: "measured"; isSimulated: boolean })[];
    skinTemperature: (SkinTemperatureRecord & { unit: "celsius"; measurementKind: "measured"; isSimulated: boolean })[];
    ambientTemperature: (AmbientTemperatureRecord & { unit: "celsius"; measurementKind: "measured"; isSimulated: false })[];
    imuSamples: (ImuSample & { unit: "g"; measurementKind: "measured"; isSimulated: boolean })[];
  };
}

function isSimRecord(deviceId: string | undefined, source?: string): boolean {
  return source === "simulator" || deviceId === "sim-aevra-001";
}

function matchesExportScope(
  deviceId: string | undefined,
  source: string | undefined,
  opts: ExportFilterOptions
): boolean {
  const isSim = isSimRecord(deviceId, source);
  if (!opts.includeSimulator && isSim) return false;
  if (opts.deviceId && deviceId !== opts.deviceId) return false;
  return true;
}

function validTimestamp(ts: unknown): ts is number {
  return typeof ts === "number" && Number.isFinite(ts) && ts > 0;
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (str.includes(",") || str.includes('"') || str.includes("\n") || str.includes("\r")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export async function readPersistedDatasets(): Promise<TelemetryDatasets> {
  if (typeof indexedDB === "undefined") {
    throw new Error("IndexedDB storage is unavailable in this environment.");
  }

  const [
    heartRate,
    pulseIntervals,
    skinTemperature,
    ambientTemperature,
    spO2,
    imuSamples,
    dailySummaries,
    sleepSessions,
    activitySessions,
  ] = await Promise.all([
    db.heartRate.orderBy("timestamp").toArray(),
    db.pulseIntervals.orderBy("timestamp").toArray(),
    db.temperature.orderBy("timestamp").toArray(),
    db.ambientTemperature.orderBy("timestamp").toArray(),
    db.spO2.orderBy("timestamp").toArray(),
    db.imuSamples.orderBy("timestamp").toArray(),
    db.dailySummaries.orderBy("date").toArray(),
    db.sleepSessions.orderBy("startMs").toArray(),
    db.activitySessions.orderBy("startMs").toArray(),
  ]);

  return {
    heartRate,
    pulseIntervals,
    skinTemperature,
    ambientTemperature,
    spO2,
    imuSamples,
    dailySummaries,
    sleepSessions,
    activitySessions,
  };
}

export function filterAndValidateDatasets(
  raw: TelemetryDatasets,
  options: ExportFilterOptions = {}
): {
  datasets: TelemetryDatasets;
  metadata: ExportMetadata;
} {
  let skippedCorruptRecords = 0;
  const devicesSet = new Set<string>();
  const sourcesSet = new Set<string>();
  const allTimestamps: number[] = [];

  const track = (deviceId: string | undefined, source: string | undefined, ts: number) => {
    if (deviceId) devicesSet.add(deviceId);
    if (source) sourcesSet.add(source);
    allTimestamps.push(ts);
  };

  const heartRate = raw.heartRate
    .filter((r) => {
      if (!matchesExportScope(r.deviceId, r.source, options)) return false;
      if (!validTimestamp(r.timestamp) || !Number.isFinite(r.bpm) || r.bpm < 20 || r.bpm > 300) {
        skippedCorruptRecords++;
        return false;
      }
      track(r.deviceId, r.source, r.timestamp);
      return true;
    })
    .sort((a, b) => a.timestamp - b.timestamp);

  const pulseIntervals = raw.pulseIntervals
    .filter((r) => {
      if (!matchesExportScope(r.deviceId, r.source, options)) return false;
      if (
        !validTimestamp(r.timestamp) ||
        !Number.isFinite(r.intervalMs) ||
        r.intervalMs < 200 ||
        r.intervalMs > 3000
      ) {
        skippedCorruptRecords++;
        return false;
      }
      track(r.deviceId, r.source, r.timestamp);
      return true;
    })
    .sort((a, b) => a.timestamp - b.timestamp);

  const skinTemperature = raw.skinTemperature
    .filter((r) => {
      if (!matchesExportScope(r.deviceId, r.source, options)) return false;
      if (
        !validTimestamp(r.timestamp) ||
        !Number.isFinite(r.celsius) ||
        r.celsius < 20 ||
        r.celsius > 42
      ) {
        skippedCorruptRecords++;
        return false;
      }
      track(r.deviceId, r.source, r.timestamp);
      return true;
    })
    .sort((a, b) => a.timestamp - b.timestamp);

  const ambientTemperature = raw.ambientTemperature
    .filter((r) => {
      if (options.deviceId && r.deviceId !== options.deviceId) return false;
      if (
        !validTimestamp(r.timestamp) ||
        !Number.isFinite(r.celsius) ||
        r.celsius < 0 ||
        r.celsius > 50
      ) {
        skippedCorruptRecords++;
        return false;
      }
      track(r.deviceId, r.source, r.timestamp);
      return true;
    })
    .sort((a, b) => a.timestamp - b.timestamp);

  const spO2 = raw.spO2
    .filter((r) => {
      if (!matchesExportScope(r.deviceId, r.source, options)) return false;
      if (
        !validTimestamp(r.timestamp) ||
        !Number.isFinite(r.percent) ||
        r.percent < 70 ||
        r.percent > 100
      ) {
        skippedCorruptRecords++;
        return false;
      }
      track(r.deviceId, r.source, r.timestamp);
      return true;
    })
    .sort((a, b) => a.timestamp - b.timestamp);

  const imuSamples = raw.imuSamples
    .filter((r) => {
      if (!matchesExportScope(r.deviceId, r.source, options)) return false;
      if (
        !validTimestamp(r.timestamp) ||
        !Number.isFinite(r.accelX) ||
        !Number.isFinite(r.accelY) ||
        !Number.isFinite(r.accelZ)
      ) {
        skippedCorruptRecords++;
        return false;
      }
      track(r.deviceId, r.source, r.timestamp);
      return true;
    })
    .sort((a, b) => a.timestamp - b.timestamp);

  const dailySummaries = raw.dailySummaries
    .filter((s) => {
      const simSource = s.deviceId === "sim-aevra-001" ? "simulator" : "derived";
      if (!matchesExportScope(s.deviceId, s.deviceId === "sim-aevra-001" ? "simulator" : "ble", options)) {
        return false;
      }
      if (!isValidCalendarDate(s.date) || !validTimestamp(s.generatedAt)) {
        skippedCorruptRecords++;
        return false;
      }
      track(s.deviceId, simSource, s.generatedAt);
      return true;
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  const sleepSessions = raw.sleepSessions
    .filter((s) => {
      if (!matchesExportScope(s.deviceId, s.source, options)) return false;
      if (
        !validTimestamp(s.startMs) ||
        !validTimestamp(s.endMs) ||
        s.endMs < s.startMs ||
        !Number.isFinite(s.durationMinutes) ||
        s.durationMinutes <= 0
      ) {
        skippedCorruptRecords++;
        return false;
      }
      track(s.deviceId, s.source, s.startMs);
      return true;
    })
    .sort((a, b) => a.startMs - b.startMs);

  const activitySessions = raw.activitySessions
    .filter((a) => {
      if (!matchesExportScope(a.deviceId, a.source, options)) return false;
      if (
        !validTimestamp(a.startMs) ||
        !validTimestamp(a.endMs) ||
        a.endMs < a.startMs ||
        !Number.isFinite(a.durationMinutes) ||
        a.durationMinutes <= 0
      ) {
        skippedCorruptRecords++;
        return false;
      }
      track(a.deviceId, a.source, a.startMs);
      return true;
    })
    .sort((a, b) => a.startMs - b.startMs);

  const recordCounts = {
    heartRate: heartRate.length,
    spO2: spO2.length,
    pulseIntervals: pulseIntervals.length,
    skinTemperature: skinTemperature.length,
    ambientTemperature: ambientTemperature.length,
    imuSamples: imuSamples.length,
    dailySummaries: dailySummaries.length,
    sleepSessions: sleepSessions.length,
    activitySessions: activitySessions.length,
  };

  const dataTypesIncluded = Object.entries(recordCounts)
    .filter(([, count]) => count > 0)
    .map(([key]) => key);

  const totalExportedRecords = Object.values(recordCounts).reduce((a, b) => a + b, 0);

  const minTs = allTimestamps.length > 0 ? Math.min(...allTimestamps) : null;
  const maxTs = allTimestamps.length > 0 ? Math.max(...allTimestamps) : null;

  const metadata: ExportMetadata = {
    exportedAt: new Date().toISOString(),
    application: "AVERA Console",
    schemaVersion: "2.0.0",
    includeSimulator: Boolean(options.includeSimulator),
    deviceFilter: options.deviceId ?? null,
    devicesIncluded: Array.from(devicesSet).sort(),
    sourcesIncluded: Array.from(sourcesSet).sort(),
    containsSimulatorData:
      sourcesSet.has("simulator") || devicesSet.has("sim-aevra-001"),
    dataTypesIncluded,
    dateRange: {
      earliestIso: minTs !== null ? new Date(minTs).toISOString() : null,
      latestIso: maxTs !== null ? new Date(maxTs).toISOString() : null,
    },
    recordCounts,
    totalExportedRecords,
    skippedCorruptRecords,
  };

  return {
    datasets: {
      heartRate,
      pulseIntervals,
      skinTemperature,
      ambientTemperature,
      spO2,
      imuSamples,
      dailySummaries,
      sleepSessions,
      activitySessions,
    },
    metadata,
  };
}

export function buildJsonExportArchive(
  raw: TelemetryDatasets,
  athlete: AthleteExportContext = {},
  options: ExportFilterOptions = {}
): TelemetryJsonArchive {
  const { datasets, metadata } = filterAndValidateDatasets(raw, options);

  return {
    metadata,
    athlete: {
      name: athlete.name ?? null,
      username: athlete.username ?? null,
      email: athlete.email ?? null,
      baselines: {
        age: athlete.baselines?.age ?? null,
        weightKg: athlete.baselines?.weightKg ?? null,
        maxHeartRateBpm: athlete.baselines?.maxHeartRateBpm ?? null,
        sleepGoalHours: athlete.baselines?.sleepGoalHours ?? null,
      },
    },
    dailySummaries: datasets.dailySummaries.map((s) => ({
      ...s,
      recoveryScore: s.recoveryScore ?? null,
      strain: s.strain ?? null,
      activityIndex: s.activityIndex ?? null,
      stepCount: s.stepCount ?? null,
      activeMinutes: s.activeMinutes ?? null,
      restingHr: s.restingHr ?? null,
      overnightHrv: s.overnightHrv ?? null,
      overnightPrvRmssd: s.overnightPrvRmssd ?? null,
      sleepDurationMinutes: s.sleepDurationMinutes ?? null,
      avgSpO2: s.avgSpO2 ?? null,
      avgTemperatureDeviation: s.avgTemperatureDeviation ?? null,
      avgSkinTempCelsius: s.avgSkinTempCelsius ?? null,
      avgRespiratoryRate: s.avgRespiratoryRate ?? null,
      measurementKind: "derived" as const,
      isSimulated: s.deviceId === "sim-aevra-001",
    })),
    sessions: {
      sleepSessions: datasets.sleepSessions.map((s) => ({
        ...s,
        measurementKind: "derived" as const,
        isSimulated: isSimRecord(s.deviceId, s.source),
      })),
      activitySessions: datasets.activitySessions.map((a) => ({
        ...a,
        measurementKind: "derived" as const,
        isSimulated: isSimRecord(a.deviceId, a.source),
      })),
    },
    measurements: {
      heartRate: datasets.heartRate.map((r) => ({
        ...r,
        unit: "bpm" as const,
        measurementKind: "measured" as const,
        isSimulated: isSimRecord(r.deviceId, r.source),
      })),
      spO2: datasets.spO2.map((r) => ({
        ...r,
        unit: "%" as const,
        measurementKind: "measured_or_estimated" as const,
        isSimulated: isSimRecord(r.deviceId, r.source),
      })),
      pulseIntervals: datasets.pulseIntervals.map((r) => ({
        ...r,
        unit: "ms" as const,
        measurementKind: "measured" as const,
        isSimulated: isSimRecord(r.deviceId, r.source),
      })),
      skinTemperature: datasets.skinTemperature.map((r) => ({
        ...r,
        unit: "celsius" as const,
        measurementKind: "measured" as const,
        isSimulated: isSimRecord(r.deviceId, r.source),
      })),
      ambientTemperature: datasets.ambientTemperature.map((r) => ({
        ...r,
        unit: "celsius" as const,
        measurementKind: "measured" as const,
        isSimulated: false as const,
      })),
      imuSamples: datasets.imuSamples.map((r) => ({
        ...r,
        unit: "g" as const,
        measurementKind: "measured" as const,
        isSimulated: isSimRecord(r.deviceId, r.source),
      })),
    },
  };
}

const CSV_HEADERS = [
  "Record_Category",
  "Timestamp_ISO",
  "Epoch_Ms",
  "Date_Local",
  "Device_ID",
  "Source",
  "Is_Simulated",
  "Measurement_Kind",
  "Heart_Rate_BPM",
  "SpO2_Percent",
  "Pulse_Interval_Ms",
  "Skin_Temp_C",
  "Ambient_Temp_C",
  "Accel_X_G",
  "Accel_Y_G",
  "Accel_Z_G",
  "Recovery_Score",
  "Resting_HR_BPM",
  "Overnight_PRV_ms",
  "Step_Count",
  "Active_Minutes",
  "Daily_Strain",
  "Sleep_Duration_Min",
  "Session_Type",
  "Algorithm_Version",
] as const;

export function buildCsvExportString(
  raw: TelemetryDatasets,
  options: ExportFilterOptions = {}
): { csv: string; metadata: ExportMetadata } {
  const { datasets, metadata } = filterAndValidateDatasets(raw, options);

  interface CsvEntry {
    sortTs: number;
    values: (string | number | boolean | null | undefined)[];
  }
  const entries: CsvEntry[] = [];

  for (const s of datasets.dailySummaries) {
    entries.push({
      sortTs: s.generatedAt,
      values: [
        "daily_summary",
        new Date(s.generatedAt).toISOString(),
        s.generatedAt,
        s.date,
        s.deviceId,
        s.deviceId === "sim-aevra-001" ? "simulator" : "aggregated",
        s.deviceId === "sim-aevra-001",
        "derived",
        null,
        s.avgSpO2 ?? null,
        null,
        s.avgSkinTempCelsius ?? null,
        null,
        null,
        null,
        null,
        s.recoveryScore ?? null,
        s.restingHr ?? null,
        s.overnightPrvRmssd ?? s.overnightHrv ?? null,
        s.stepCount ?? null,
        s.activeMinutes ?? null,
        s.strain ?? null,
        s.sleepDurationMinutes ?? null,
        null,
        s.algorithmVersion,
      ],
    });
  }

  for (const s of datasets.sleepSessions) {
    entries.push({
      sortTs: s.startMs,
      values: [
        "sleep_session",
        new Date(s.startMs).toISOString(),
        s.startMs,
        localDateString(new Date(s.endMs)),
        s.deviceId,
        s.source,
        isSimRecord(s.deviceId, s.source),
        "derived",
        s.avgHrDuringSleep ?? null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        s.avgHrvDuringSleep ?? null,
        null,
        null,
        null,
        s.durationMinutes,
        "sleep",
        s.algorithmVersion,
      ],
    });
  }

  for (const a of datasets.activitySessions) {
    entries.push({
      sortTs: a.startMs,
      values: [
        "activity_session",
        new Date(a.startMs).toISOString(),
        a.startMs,
        localDateString(new Date(a.startMs)),
        a.deviceId,
        a.source,
        isSimRecord(a.deviceId, a.source),
        "derived",
        a.avgHr ?? null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        a.durationMinutes,
        a.strain,
        null,
        a.type,
        a.algorithmVersion,
      ],
    });
  }

  for (const r of datasets.heartRate) {
    entries.push({
      sortTs: r.timestamp,
      values: [
        "heart_rate",
        new Date(r.timestamp).toISOString(),
        r.timestamp,
        localDateString(new Date(r.timestamp)),
        r.deviceId,
        r.source,
        isSimRecord(r.deviceId, r.source),
        "measured",
        r.bpm,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        r.algorithmVersion ?? null,
      ],
    });
  }

  for (const r of datasets.spO2) {
    entries.push({
      sortTs: r.timestamp,
      values: [
        "spo2",
        new Date(r.timestamp).toISOString(),
        r.timestamp,
        localDateString(new Date(r.timestamp)),
        r.deviceId,
        r.source,
        isSimRecord(r.deviceId, r.source),
        "measured_or_estimated",
        null,
        r.percent,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        r.algorithmVersion ?? null,
      ],
    });
  }

  for (const r of datasets.pulseIntervals) {
    entries.push({
      sortTs: r.timestamp,
      values: [
        "pulse_interval",
        new Date(r.timestamp).toISOString(),
        r.timestamp,
        localDateString(new Date(r.timestamp)),
        r.deviceId,
        r.source,
        isSimRecord(r.deviceId, r.source),
        "measured",
        null,
        null,
        r.intervalMs,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        r.algorithmVersion ?? null,
      ],
    });
  }

  for (const r of datasets.skinTemperature) {
    entries.push({
      sortTs: r.timestamp,
      values: [
        "skin_temperature",
        new Date(r.timestamp).toISOString(),
        r.timestamp,
        localDateString(new Date(r.timestamp)),
        r.deviceId,
        r.source,
        isSimRecord(r.deviceId, r.source),
        "measured",
        null,
        null,
        null,
        r.celsius,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        r.algorithmVersion ?? null,
      ],
    });
  }

  for (const r of datasets.ambientTemperature) {
    entries.push({
      sortTs: r.timestamp,
      values: [
        "ambient_temperature",
        new Date(r.timestamp).toISOString(),
        r.timestamp,
        localDateString(new Date(r.timestamp)),
        r.deviceId,
        r.source,
        false,
        "measured",
        null,
        null,
        null,
        null,
        r.celsius,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        r.algorithmVersion ?? null,
      ],
    });
  }

  for (const r of datasets.imuSamples) {
    entries.push({
      sortTs: r.timestamp,
      values: [
        "imu_sample",
        new Date(r.timestamp).toISOString(),
        r.timestamp,
        localDateString(new Date(r.timestamp)),
        r.deviceId,
        r.source,
        isSimRecord(r.deviceId, r.source),
        "measured",
        null,
        null,
        null,
        null,
        null,
        r.accelX,
        r.accelY,
        r.accelZ,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        r.algorithmVersion ?? null,
      ],
    });
  }

  entries.sort((a, b) => a.sortTs - b.sortTs);

  const lines = [
    CSV_HEADERS.join(","),
    ...entries.map((e) => e.values.map(escapeCsvCell).join(",")),
  ];

  return { csv: lines.join("\n"), metadata };
}

export async function generateTelemetryJsonExport(
  athlete: AthleteExportContext = {},
  options: ExportFilterOptions = {}
): Promise<TelemetryJsonArchive> {
  const datasets = await readPersistedDatasets();
  return buildJsonExportArchive(datasets, athlete, options);
}

export async function generateTelemetryCsvExport(
  options: ExportFilterOptions = {}
): Promise<{ csv: string; metadata: ExportMetadata }> {
  const datasets = await readPersistedDatasets();
  return buildCsvExportString(datasets, options);
}
