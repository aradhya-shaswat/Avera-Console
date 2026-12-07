import { db } from "@/lib/db/client/dexie";
import type { DailySummary } from "@/lib/contracts/measurement";
import { isValidCalendarDate } from "@/lib/contracts/sync";
import {
  isSimulatorAdapterDeviceId,
  isSimulatorOrigin,
} from "@/lib/contracts/provenance";
import { ANALYTICS_VERSION, computeRecoveryScore } from "@/lib/analytics/recovery";
import { computeRestingHr } from "@/lib/analytics/heart-rate";
import { computeRmssd } from "@/lib/analytics/hrv";
import {
  computeAccelMagnitude,
  estimateStepCount,
  computeActivityIndex,
  classifyActivityIntensity,
  computeDailyStrain,
} from "@/lib/analytics/activity";
import { computeSleepScore } from "@/lib/analytics/sleep";
import { generateId, localDateString } from "@/lib/utils";

export interface UserBaselines {
  restingHrMean?: number;
  restingHrSd?: number;
  prvRmssdMean?: number;
  prvRmssdSd?: number;
  skinTempBaseline?: number;
}

function getEffectiveImuRateHz(samples: { sampleRateHz: number; timestamp: number }[]): number {
  const validRates = samples
    .map((s) => s.sampleRateHz)
    .filter((r) => Number.isFinite(r) && r > 0)
    .sort((a, b) => a - b);

  if (validRates.length > 0) {
    return validRates[Math.floor(validRates.length / 2)];
  }

  if (samples.length >= 2) {
    const deltas: number[] = [];
    for (let i = 1; i < samples.length; i++) {
      const dt = samples[i].timestamp - samples[i - 1].timestamp;
      if (dt > 0 && dt <= 1000) deltas.push(dt);
    }
    if (deltas.length > 0) {
      deltas.sort((a, b) => a - b);
      const medianDt = deltas[Math.floor(deltas.length / 2)];
      if (medianDt > 0) {
        return Math.max(1, Math.round(1000 / medianDt));
      }
    }
  }

  return 10;
}

export async function aggregateDailyMetrics(
  deviceId: string,
  targetDateStr?: string,
  baselines: UserBaselines = {},
  options: { simulatorOnly?: boolean } = {}
): Promise<DailySummary | null> {
  if (typeof indexedDB === "undefined") {
    return null;
  }

  const isSimulatorAggregation =
    options.simulatorOnly === true || isSimulatorAdapterDeviceId(deviceId);

  const matchesAggregationOrigin = (record: Record<string, unknown>) =>
    isSimulatorAggregation ? isSimulatorOrigin(record) : !isSimulatorOrigin(record);

  const dateStr = targetDateStr ?? localDateString(new Date());
  if (!isValidCalendarDate(dateStr)) {
    throw new Error(`Invalid target date: ${dateStr}`);
  }

  const [year, month, day] = dateStr.split("-").map(Number);
  const startOfDay = new Date(year, month - 1, day, 0, 0, 0, 0).getTime();
  const endOfDay = new Date(year, month - 1, day, 23, 59, 59, 999).getTime();
  const yesterdayStr = localDateString(new Date(year, month - 1, day - 1));

  const [
    hrRecords,
    piRecords,
    tempRecords,
    spo2Records,
    imuRecordsRaw,
    sleepSessionsToday,
    activitySessionsToday,
    yesterdaySummaryRaw,
  ] = await Promise.all([
    db.heartRate
      .where("timestamp")
      .between(startOfDay, endOfDay, true, true)
      .and((r) => r.deviceId === deviceId && matchesAggregationOrigin(r))
      .toArray(),
    db.pulseIntervals
      .where("timestamp")
      .between(startOfDay, endOfDay, true, true)
      .and((r) => r.deviceId === deviceId && matchesAggregationOrigin(r))
      .toArray(),
    db.temperature
      .where("timestamp")
      .between(startOfDay, endOfDay, true, true)
      .and((r) => r.deviceId === deviceId && matchesAggregationOrigin(r))
      .toArray(),
    db.spO2
      .where("timestamp")
      .between(startOfDay, endOfDay, true, true)
      .and((r) => r.deviceId === deviceId && matchesAggregationOrigin(r))
      .toArray(),
    db.imuSamples
      .where("timestamp")
      .between(startOfDay, endOfDay, true, true)
      .and((r) => r.deviceId === deviceId && matchesAggregationOrigin(r))
      .toArray(),
    db.sleepSessions
      .where("startMs")
      .between(startOfDay - 18 * 3600000, endOfDay, true, true)
      .and(
        (s) =>
          s.deviceId === deviceId &&
          s.endMs >= startOfDay &&
          s.endMs <= endOfDay &&
          matchesAggregationOrigin(s)
      )
      .toArray(),
    db.activitySessions
      .where("startMs")
      .between(startOfDay, endOfDay, true, true)
      .and((a) => a.deviceId === deviceId && matchesAggregationOrigin(a))
      .toArray(),
    db.dailySummaries.get([yesterdayStr, deviceId]),
  ]);

  const yesterdaySummary =
    yesterdaySummaryRaw &&
    (isSimulatorAggregation
      ? isSimulatorOrigin(yesterdaySummaryRaw)
      : !isSimulatorOrigin(yesterdaySummaryRaw))
      ? yesterdaySummaryRaw
      : undefined;

  const hasTelemetry =
    hrRecords.length > 0 ||
    piRecords.length > 0 ||
    tempRecords.length > 0 ||
    spo2Records.length > 0 ||
    imuRecordsRaw.length > 0 ||
    sleepSessionsToday.length > 0 ||
    activitySessionsToday.length > 0;

  if (!hasTelemetry) {
    return null;
  }

  const rawRestingHr = hrRecords.length >= 5 ? computeRestingHr(hrRecords) : null;
  const restingHr = rawRestingHr !== null ? Math.round(rawRestingHr) : null;

  const cleanIntervals = piRecords
    .filter((p) => !p.artifactFlag && p.intervalMs > 300 && p.intervalMs < 2000)
    .map((p) => p.intervalMs);
  const overnightPrvRmssd =
    cleanIntervals.length >= 5 ? computeRmssd(cleanIntervals) : null;

  const imuRecords = [...imuRecordsRaw].sort((a, b) => a.timestamp - b.timestamp);
  const effectiveHz = getEffectiveImuRateHz(imuRecords);
  const magnitudes = imuRecords.map((s) =>
    computeAccelMagnitude(s.accelX, s.accelY, s.accelZ)
  );

  let stepCount: number | null = null;
  let activeMinutes: number | null = null;
  let activityIndex: number | null = null;

  if (imuRecords.length > 0) {
    stepCount = magnitudes.length >= 10 ? estimateStepCount(magnitudes, effectiveHz) : 0;

    let lightMinutes = 0;
    let moderateMinutes = 0;
    let vigorousMinutes = 0;
    const windowSize = Math.max(5, Math.round(effectiveHz * 5));

    for (let i = 0; i < magnitudes.length; i += windowSize) {
      const slice = magnitudes.slice(i, i + windowSize);
      if (slice.length < 5) continue;
      const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
      const variance =
        slice.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) /
        slice.length;
      const intensity = classifyActivityIntensity(variance);

      const fractionMin = slice.length / (effectiveHz * 60);
      if (intensity === "light") lightMinutes += fractionMin;
      else if (intensity === "moderate") moderateMinutes += fractionMin;
      else if (intensity === "vigorous") vigorousMinutes += fractionMin;
    }

    activeMinutes = Math.round(lightMinutes + moderateMinutes + vigorousMinutes);
    const sedentaryMinutes = Math.max(0, 1440 - activeMinutes);
    activityIndex = computeActivityIndex({
      activeMinutes,
      sedentaryMinutes,
      lightMinutes: Math.round(lightMinutes),
      moderateMinutes: Math.round(moderateMinutes),
      vigorousMinutes: Math.round(vigorousMinutes),
    });
  } else if (activitySessionsToday.length > 0) {
    activeMinutes = Math.round(
      activitySessionsToday.reduce((sum, s) => sum + s.durationMinutes, 0)
    );
  }

  const strain =
    activitySessionsToday.length > 0 ? computeDailyStrain(activitySessionsToday) : null;

  const sleepDurationMinutes =
    sleepSessionsToday.length > 0
      ? Math.round(sleepSessionsToday.reduce((sum, s) => sum + s.durationMinutes, 0))
      : null;

  const latestSleep =
    sleepSessionsToday.length > 0
      ? [...sleepSessionsToday].sort((a, b) => a.endMs - b.endMs)[sleepSessionsToday.length - 1]
      : null;
  const actualSleepScore = latestSleep ? computeSleepScore(latestSleep) : null;

  const avgSkinTempCelsius =
    tempRecords.length > 0
      ? +(
          tempRecords.reduce((s, t) => s + t.celsius, 0) / tempRecords.length
        ).toFixed(1)
      : null;

  const explicitBaseline =
    baselines.skinTempBaseline ??
    tempRecords.find((t) => typeof t.skinTempBaseline === "number")?.skinTempBaseline;

  const precomputedDeviations = tempRecords
    .map((t) => t.deviationFromBaseline)
    .filter((d): d is number => typeof d === "number" && Number.isFinite(d));

  let avgTemperatureDeviation: number | null = null;
  if (precomputedDeviations.length > 0) {
    avgTemperatureDeviation = +(
      precomputedDeviations.reduce((s, v) => s + v, 0) / precomputedDeviations.length
    ).toFixed(1);
  } else if (avgSkinTempCelsius !== null && explicitBaseline !== undefined) {
    avgTemperatureDeviation = +(avgSkinTempCelsius - explicitBaseline).toFixed(1);
  }

  const avgSpO2 =
    spo2Records.length > 0
      ? +(
          spo2Records.reduce((s, o) => s + o.percent, 0) / spo2Records.length
        ).toFixed(1)
      : null;

  const personalHrvBaseline =
    baselines.prvRmssdMean !== undefined && baselines.prvRmssdSd !== undefined
      ? { mean: baselines.prvRmssdMean, sd: baselines.prvRmssdSd }
      : null;

  const personalRhrBaseline =
    baselines.restingHrMean !== undefined && baselines.restingHrSd !== undefined
      ? { mean: baselines.restingHrMean, sd: baselines.restingHrSd }
      : null;

  const recoveryScore = computeRecoveryScore({
    overnightPrvRmssd,
    personalHrvBaseline,
    restingHr,
    personalRhrBaseline,
    sleepScore: actualSleepScore,
    previousDayActivityIndex: yesterdaySummary?.activityIndex ?? null,
    spO2: avgSpO2,
  });

  const persistSummaryAndQueue = async (): Promise<DailySummary> => {
    const existingSummary = await db.dailySummaries.get([dateStr, deviceId]);
    const summaryId = existingSummary?.id ?? generateId();
    const now = Date.now();

    const summarySource = isSimulatorAggregation
      ? ("simulator" as const)
      : hrRecords.find((r) => !isSimulatorOrigin(r))?.source ??
        piRecords.find((r) => !isSimulatorOrigin(r))?.source ??
        tempRecords.find((r) => !isSimulatorOrigin(r))?.source ??
        spo2Records.find((r) => !isSimulatorOrigin(r))?.source ??
        imuRecordsRaw.find((r) => !isSimulatorOrigin(r))?.source ??
        sleepSessionsToday.find((s) => !isSimulatorOrigin(s))?.source ??
        activitySessionsToday.find((a) => !isSimulatorOrigin(a))?.source;

    const summary: DailySummary = {
      id: summaryId,
      date: dateStr,
      deviceId,
      recoveryScore,
      strain,
      activityIndex,
      stepCount,
      activeMinutes,
      restingHr,
      overnightHrv: overnightPrvRmssd,
      overnightPrvRmssd,
      sleepDurationMinutes,
      avgSpO2,
      avgTemperatureDeviation,
      avgSkinTempCelsius,
      avgRespiratoryRate: null,
      algorithmVersion: ANALYTICS_VERSION,
      generatedAt: now,
      ...(summarySource ? { source: summarySource } : {}),
      isSimulated: isSimulatorAggregation,
    };

    await db.dailySummaries.put(summary);

    const hasRealHardwareSource =
      !isSimulatorAggregation &&
      !isSimulatorOrigin(summary) &&
      (hrRecords.some((r) => !isSimulatorOrigin(r)) ||
        piRecords.some((r) => !isSimulatorOrigin(r)) ||
        tempRecords.some((r) => !isSimulatorOrigin(r)) ||
        spo2Records.some((r) => !isSimulatorOrigin(r)) ||
        imuRecordsRaw.some((r) => !isSimulatorOrigin(r)) ||
        sleepSessionsToday.some((s) => !isSimulatorOrigin(s)) ||
        activitySessionsToday.some((a) => !isSimulatorOrigin(a)));

    // Simulator summaries remain local to IndexedDB and are never synced to cloud tables.
    if (!hasRealHardwareSource) {
      return summary;
    }

    const relatedQueueRows = await db.syncQueue
      .where("entityId")
      .equals(summaryId)
      .toArray();
    const maxVersion = relatedQueueRows.reduce(
      (max, row) => Math.max(max, row.localVersion),
      0
    );
    const nextVersion = maxVersion + 1;

    let existingPending = relatedQueueRows.find((r) => r.status === "pending");

    if (!existingPending) {
      const legacyPending = await db.syncQueue
        .where("entityType")
        .equals("daily_summary")
        .and((r) => r.status === "pending" && (r.entityId === dateStr || !r.entityId))
        .first();
      if (legacyPending) {
        await db.syncQueue.update(legacyPending.id, {
          entityId: summaryId,
          localVersion: nextVersion,
          createdAt: now,
          errorMessage: null,
        });
        existingPending = legacyPending;
      }
    }

    if (existingPending) {
      await db.syncQueue.update(existingPending.id, {
        localVersion: nextVersion,
        createdAt: now,
        errorMessage: null,
      });
    } else {
      const lastRecord = relatedQueueRows[relatedQueueRows.length - 1];
      await db.syncQueue.put({
        id: generateId(),
        entityType: "daily_summary",
        entityId: summaryId,
        direction: "upload",
        status: "pending",
        localVersion: nextVersion,
        remoteVersion: lastRecord?.remoteVersion ?? null,
        createdAt: now,
        syncedAt: null,
        errorMessage: null,
      });
    }

    return summary;
  };

  if (typeof db.transaction === "function") {
    return db.transaction("rw", [db.dailySummaries, db.syncQueue], persistSummaryAndQueue);
  }
  return persistSummaryAndQueue();
}
