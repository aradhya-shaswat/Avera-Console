"use client";

import { useEffect, useMemo, useState } from "react";
import { dailySummaryRepo, sleepRepo } from "@/lib/db/client/repositories";
import {
  computeRecoveryScore,
  classifyRecovery,
  recommendDailyStrain,
} from "@/lib/analytics/recovery";
import { computeSleepScore } from "@/lib/analytics/sleep";
import type { DailySummary } from "@/lib/contracts/measurement";
import type { SleepSession } from "@/lib/contracts/sleep";
import { useDeviceStore } from "@/store";
import { resolveSourceScope } from "@/lib/contracts/provenance";

export interface PersonalBaselineStats {
  mean: number;
  sd: number;
  sampleCount: number;
}

export interface RecoveryData {
  recoveryScore: number | null;
  classification: "green" | "yellow" | "red" | null;
  recommendation: { min: number; max: number; label: string } | null;
  overnightPrv: number | null;
  restingHr: number | null;
  sleepScore: number | null;
  previousActivityIndex: number | null;
  spO2: number | null;
  prvBaseline: PersonalBaselineStats | null;
  rhrBaseline: PersonalBaselineStats | null;
  prvDelta: number | null;
  rhrDelta: number | null;
  prvHistory: { date: string; rmssd: number; deviceId: string }[];
  prvHistoryMean: number | null;
  contributors: string[];
  missingInputs: string[];
  latestDate: string | null;
  deviceId: string | null;
  isSimulated: boolean;
  isStale: boolean;
  hasData: boolean;
}

export const emptyRecoveryData: RecoveryData = {
  recoveryScore: null,
  classification: null,
  recommendation: null,
  overnightPrv: null,
  restingHr: null,
  sleepScore: null,
  previousActivityIndex: null,
  spO2: null,
  prvBaseline: null,
  rhrBaseline: null,
  prvDelta: null,
  rhrDelta: null,
  prvHistory: [],
  prvHistoryMean: null,
  contributors: [],
  missingInputs: [
    "overnightPrv",
    "restingHr",
    "sleepScore",
    "previousActivityIndex",
    "personalHrvBaseline",
    "personalRhrBaseline",
  ],
  latestDate: null,
  deviceId: null,
  isSimulated: false,
  isStale: false,
  hasData: false,
};

const MIN_BASELINE_DAYS = 3;
const SUMMARY_STALE_MS = 48 * 3600000;

function computeBaselineStats(values: number[]): PersonalBaselineStats | null {
  const valid = values.filter((v) => Number.isFinite(v) && v > 0);
  if (valid.length < MIN_BASELINE_DAYS) return null;
  const mean = valid.reduce((s, v) => s + v, 0) / valid.length;
  const variance =
    valid.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / valid.length;
  const sd = Math.sqrt(variance);
  return {
    mean: Math.round(mean * 10) / 10,
    sd: Math.round(sd * 10) / 10,
    sampleCount: valid.length,
  };
}

function validNumberOrNull(
  v: unknown,
  min?: number,
  max?: number
): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  if (min !== undefined && v < min) return null;
  if (max !== undefined && v > max) return null;
  return v;
}

export function deriveRecoveryData(params: {
  summaries: DailySummary[];
  sleepSessions: SleepSession[];
  isSimulatorActive: boolean;
  activeDeviceId: string | null;
  now?: number;
}): RecoveryData {
  const {
    summaries,
    sleepSessions,
    isSimulatorActive,
    activeDeviceId,
    now = Date.now(),
  } = params;

  const sourceScoped = summaries.filter((s) => {
    const isSim = s.deviceId === "sim-aevra-001";
    return isSimulatorActive ? isSim : !isSim;
  });

  if (sourceScoped.length === 0) {
    return emptyRecoveryData;
  }

  const sortedNewest = [...sourceScoped].sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return (b.generatedAt ?? 0) - (a.generatedAt ?? 0);
  });

  const resolvedDeviceId = activeDeviceId ?? sortedNewest[0]?.deviceId ?? null;
  const deviceSummaries = resolvedDeviceId
    ? sortedNewest.filter((s) => s.deviceId === resolvedDeviceId)
    : sortedNewest;

  if (deviceSummaries.length === 0) {
    return emptyRecoveryData;
  }

  const latest = deviceSummaries[0];
  const previousDay = deviceSummaries.length > 1 ? deviceSummaries[1] : null;
  const isSimulated = latest.deviceId === "sim-aevra-001";

  const latestGeneratedAt = Number.isFinite(latest.generatedAt) ? latest.generatedAt : 0;
  const isStale = latestGeneratedAt <= 0 || now - latestGeneratedAt > SUMMARY_STALE_MS;

  const chronological = [...deviceSummaries].reverse();
  const prvHistory = chronological
    .map((s) => {
      const rmssd = validNumberOrNull(s.overnightPrvRmssd ?? s.overnightHrv, 1, 500);
      if (rmssd === null) return null;
      return {
        date: s.date,
        rmssd: Math.round(rmssd * 10) / 10,
        deviceId: s.deviceId,
      };
    })
    .filter((pt): pt is { date: string; rmssd: number; deviceId: string } => pt !== null);

  const prvHistoryMean =
    prvHistory.length >= 2
      ? Math.round(
          (prvHistory.reduce((s, d) => s + d.rmssd, 0) / prvHistory.length) * 10
        ) / 10
      : null;

  const overnightPrv = validNumberOrNull(
    latest.overnightPrvRmssd ?? latest.overnightHrv,
    1,
    500
  );
  const restingHr = validNumberOrNull(latest.restingHr, 20, 220);
  const spO2 = validNumberOrNull(latest.avgSpO2, 70, 100);
  const previousActivityIndex = previousDay
    ? validNumberOrNull(previousDay.activityIndex, 0, 100)
    : null;

  const scopedSleep = sleepSessions.filter(
    (s) =>
      (isSimulatorActive ? s.source === "simulator" : s.source !== "simulator") &&
      (!resolvedDeviceId || s.deviceId === resolvedDeviceId)
  );
  const matchedSleep =
    scopedSleep.length > 0
      ? [...scopedSleep].sort((a, b) => b.endMs - a.endMs)[0]
      : null;
  const sleepScore = matchedSleep ? computeSleepScore(matchedSleep) : null;

  // Personal baselines require >= 3 valid prior/historical days
  const priorSummaries = deviceSummaries.slice(1);
  const prvBaseline = computeBaselineStats(
    priorSummaries
      .map((s) => validNumberOrNull(s.overnightPrvRmssd ?? s.overnightHrv, 1, 500))
      .filter((v): v is number => v !== null)
  );
  const rhrBaseline = computeBaselineStats(
    priorSummaries
      .map((s) => validNumberOrNull(s.restingHr, 20, 220))
      .filter((v): v is number => v !== null)
  );

  const prvDelta =
    overnightPrv !== null && prvBaseline !== null
      ? Math.round((overnightPrv - prvBaseline.mean) * 10) / 10
      : null;
  const rhrDelta =
    restingHr !== null && rhrBaseline !== null
      ? Math.round((restingHr - rhrBaseline.mean) * 10) / 10
      : null;

  // Require valid non-stale PRV AND at least one corroborating valid signal (RHR, sleep, or prior PRV baseline)
  const hasCorroboratingInput =
    restingHr !== null || sleepScore !== null || prvBaseline !== null;

  const score =
    !isStale && overnightPrv !== null && hasCorroboratingInput
      ? computeRecoveryScore({
          overnightPrvRmssd: overnightPrv,
          personalHrvBaseline: prvBaseline
            ? { mean: prvBaseline.mean, sd: prvBaseline.sd }
            : null,
          restingHr,
          personalRhrBaseline: rhrBaseline
            ? { mean: rhrBaseline.mean, sd: rhrBaseline.sd }
            : null,
          sleepScore,
          previousDayActivityIndex: previousActivityIndex,
          spO2,
        })
      : null;

  const contributors: string[] = [];
  const missingInputs: string[] = [];

  if (overnightPrv !== null) contributors.push("Overnight PRV");
  else missingInputs.push("Overnight PRV (requires >= 5 valid pulse intervals)");

  if (restingHr !== null) contributors.push("Resting HR");
  else missingInputs.push("Resting HR (requires >= 5 valid HR samples)");

  if (sleepScore !== null) contributors.push("Sleep Score");
  else missingInputs.push("Sleep Score (no sleep session recorded)");

  if (previousActivityIndex !== null) contributors.push("Prior Day Activity");
  else missingInputs.push("Prior Day Activity");

  if (spO2 !== null) contributors.push("SpO₂");
  else missingInputs.push("SpO₂");

  if (prvBaseline !== null) contributors.push(`PRV Baseline (${prvBaseline.sampleCount}d)`);
  else missingInputs.push(`Personal PRV Baseline (needs ${MIN_BASELINE_DAYS}+ prior days)`);

  if (rhrBaseline !== null) contributors.push(`RHR Baseline (${rhrBaseline.sampleCount}d)`);
  else missingInputs.push(`Personal RHR Baseline (needs ${MIN_BASELINE_DAYS}+ prior days)`);

  const hasAnyMetric =
    score !== null ||
    overnightPrv !== null ||
    restingHr !== null ||
    spO2 !== null ||
    prvHistory.length > 0;

  return {
    recoveryScore: score,
    classification: score !== null ? classifyRecovery(score) : null,
    recommendation: score !== null ? recommendDailyStrain(score) : null,
    overnightPrv: overnightPrv !== null ? Math.round(overnightPrv * 10) / 10 : null,
    restingHr: restingHr !== null ? Math.round(restingHr) : null,
    sleepScore,
    previousActivityIndex:
      previousActivityIndex !== null ? Math.round(previousActivityIndex) : null,
    spO2: spO2 !== null ? Math.round(spO2 * 10) / 10 : null,
    prvBaseline,
    rhrBaseline,
    prvDelta,
    rhrDelta,
    prvHistory,
    prvHistoryMean,
    contributors,
    missingInputs,
    latestDate: latest.date,
    deviceId: latest.deviceId,
    isSimulated,
    isStale,
    hasData: hasAnyMetric,
  };
}

export function useRecoveryData(): { data: RecoveryData; isLoading: boolean } {
  const deviceState = useDeviceStore((s) => s.deviceState);
  const deviceInfo = useDeviceStore((s) => s.deviceInfo);
  const isStreaming = useDeviceStore((s) => s.isStreaming);

  const scope = useMemo(
    () =>
      resolveSourceScope({
        deviceState,
        deviceInfo,
        isStreaming: isStreaming || deviceState.connectionState === "connected",
      }),
    [deviceState, deviceInfo, isStreaming]
  );

  const [summaries, setSummaries] = useState<DailySummary[]>([]);
  const [sleepSessions, setSleepSessions] = useState<SleepSession[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let mounted = true;

    async function loadData() {
      setIsLoading(true);
      try {
        const persistedHwDevice =
          typeof localStorage !== "undefined" && !scope.isSimulatorActive
            ? localStorage.getItem("avera_last_hw_device_id")
            : null;
        const queryDeviceId = scope.activeDeviceId ?? persistedHwDevice ?? undefined;
        const repoScope = {
          deviceId: queryDeviceId,
          includeSimulator: scope.includeSimulator,
          simulatorOnly: scope.isSimulatorActive,
        };

        const [rows, sleeps] = await Promise.all([
          dailySummaryRepo.queryLast(14, repoScope),
          sleepRepo.queryLast(7, repoScope),
        ]);

        if (!mounted) return;
        setSummaries(rows);
        setSleepSessions(sleeps);
      } finally {
        if (mounted) setIsLoading(false);
      }
    }

    loadData();
    return () => {
      mounted = false;
    };
  }, [scope.activeDeviceId, scope.includeSimulator, scope.isSimulatorActive]);

  const data = useMemo(
    () =>
      deriveRecoveryData({
        summaries,
        sleepSessions,
        isSimulatorActive: scope.isSimulatorActive,
        activeDeviceId: scope.activeDeviceId,
      }),
    [summaries, sleepSessions, scope.isSimulatorActive, scope.activeDeviceId]
  );

  return { data, isLoading };
}
