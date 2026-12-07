"use client";

import { useEffect, useMemo, useState } from "react";
import { activityRepo, imuRepo } from "@/lib/db/client/repositories";
import {
  computeAccelMagnitude,
  classifyActivityIntensity,
  computeActivityIndex,
  computeDailyStrain,
  computeKilojoules,
  estimateStepCount,
} from "@/lib/analytics/activity";
import type { ActivitySession } from "@/lib/contracts/activity";
import type { ImuSample } from "@/lib/contracts/measurement";
import { useDeviceStore, useMetricsStore } from "@/store";
import { useUserProfile } from "@/lib/auth/use-profile";
import { resolveSourceScope } from "@/lib/contracts/provenance";

export interface ActivityIntensityBucket {
  label: "Sedentary" | "Light" | "Moderate" | "Vigorous";
  minutes: number;
  color: string;
}

export interface ActivityData {
  activityIndex: number | null;
  activeMinutes: number | null;
  stepCount: number | null;
  stepSource: "persisted_imu" | "live_firmware" | "unavailable";
  peakIntensity: "Sedentary" | "Light" | "Moderate" | "Vigorous" | null;
  strain: number | null;
  energyKj: number | null;
  energyKcal: number | null;
  energyReason: string | null;
  intensityDistribution: ActivityIntensityBucket[];
  totalTrackedMinutes: number;
  samplingRateHz: number | null;
  sessionCount: number;
  deviceId: string | null;
  isSimulated: boolean;
  isLiveHardware: boolean;
  hasData: boolean;
}

export const emptyActivityData: ActivityData = {
  activityIndex: null,
  activeMinutes: null,
  stepCount: null,
  stepSource: "unavailable",
  peakIntensity: null,
  strain: null,
  energyKj: null,
  energyKcal: null,
  energyReason:
    "Unavailable: energy estimation requires recorded activity sessions with heart rate and body mass",
  intensityDistribution: [],
  totalTrackedMinutes: 0,
  samplingRateHz: null,
  sessionCount: 0,
  deviceId: null,
  isSimulated: false,
  isLiveHardware: false,
  hasData: false,
};

function computeEffectiveSampleRateHz(samples: ImuSample[]): number | null {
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

  return null;
}

export function deriveActivityData(params: {
  imuSamples: ImuSample[];
  sessions: ActivitySession[];
  isStreaming: boolean;
  isSimulatorActive: boolean;
  activeDeviceId: string | null;
  liveSteps: number | null;
  liveActivityLevel: "sedentary" | "light" | "moderate" | "vigorous" | null;
  weightKg: number | null;
}): ActivityData {
  const {
    imuSamples,
    sessions,
    isStreaming,
    isSimulatorActive,
    activeDeviceId,
    liveSteps,
    liveActivityLevel,
    weightKg,
  } = params;

  const scopedImuRaw = imuSamples.filter((s) => {
    if (
      !Number.isFinite(s.timestamp) ||
      s.timestamp <= 0 ||
      !Number.isFinite(s.accelX) ||
      !Number.isFinite(s.accelY) ||
      !Number.isFinite(s.accelZ)
    ) {
      return false;
    }
    return isSimulatorActive ? s.source === "simulator" : s.source !== "simulator";
  });

  const scopedSessionsRaw = sessions.filter((s) => {
    if (!Number.isFinite(s.startMs) || !Number.isFinite(s.endMs) || s.endMs < s.startMs) {
      return false;
    }
    if (!Number.isFinite(s.durationMinutes) || s.durationMinutes <= 0) {
      return false;
    }
    return isSimulatorActive ? s.source === "simulator" : s.source !== "simulator";
  });

  const resolvedDeviceId =
    activeDeviceId ??
    scopedSessionsRaw[0]?.deviceId ??
    scopedImuRaw[scopedImuRaw.length - 1]?.deviceId ??
    null;

  const scopedImuAll = resolvedDeviceId
    ? scopedImuRaw.filter((s) => s.deviceId === resolvedDeviceId)
    : scopedImuRaw;

  const scopedSessions = resolvedDeviceId
    ? scopedSessionsRaw.filter((s) => s.deviceId === resolvedDeviceId)
    : scopedSessionsRaw;

  const dedupedByTs = new Map<number, ImuSample>();
  for (const s of scopedImuAll) {
    if (!dedupedByTs.has(s.timestamp)) {
      dedupedByTs.set(s.timestamp, s);
    }
  }
  const imu = Array.from(dedupedByTs.values()).sort((a, b) => a.timestamp - b.timestamp);

  const samplingRateHz = imu.length > 0 ? computeEffectiveSampleRateHz(imu) : null;

  let sedentaryRaw = 0;
  let lightRaw = 0;
  let moderateRaw = 0;
  let vigorousRaw = 0;
  let peakIntensity: ActivityData["peakIntensity"] = null;
  let imuSteps: number | null = null;

  if (imu.length >= 5 && samplingRateHz !== null && samplingRateHz > 0) {
    const magnitudes = imu.map((s) =>
      computeAccelMagnitude(s.accelX, s.accelY, s.accelZ)
    );

    if (magnitudes.length >= 10) {
      imuSteps = estimateStepCount(magnitudes, samplingRateHz);
    }

    const windowSize = Math.max(5, Math.round(samplingRateHz * 5));
    for (let i = 0; i < magnitudes.length; i += windowSize) {
      const slice = magnitudes.slice(i, i + windowSize);
      if (slice.length < 5) continue;
      const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
      const variance =
        slice.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / slice.length;
      const intensity = classifyActivityIntensity(variance);
      const fractionMin = slice.length / (samplingRateHz * 60);

      if (intensity === "vigorous") {
        vigorousRaw += fractionMin;
        peakIntensity = "Vigorous";
      } else if (intensity === "moderate") {
        moderateRaw += fractionMin;
        if (peakIntensity !== "Vigorous") peakIntensity = "Moderate";
      } else if (intensity === "light") {
        lightRaw += fractionMin;
        if (peakIntensity !== "Vigorous" && peakIntensity !== "Moderate") {
          peakIntensity = "Light";
        }
      } else {
        sedentaryRaw += fractionMin;
        if (peakIntensity === null) peakIntensity = "Sedentary";
      }
    }
  }

  const hasImuWindows =
    sedentaryRaw + lightRaw + moderateRaw + vigorousRaw > 0;

  const sedentaryMin = Math.round(sedentaryRaw);
  const lightMin = Math.round(lightRaw);
  const moderateMin = Math.round(moderateRaw);
  const vigorousMin = Math.round(vigorousRaw);
  const imuTotalMin = sedentaryMin + lightMin + moderateMin + vigorousMin;
  const imuActiveMin = lightMin + moderateMin + vigorousMin;

  const sessionDurationTotal =
    scopedSessions.length > 0
      ? Math.round(scopedSessions.reduce((sum, s) => sum + s.durationMinutes, 0))
      : null;

  const activeMinutes = hasImuWindows
    ? imuActiveMin
    : sessionDurationTotal !== null
    ? sessionDurationTotal
    : null;

  const activityIndex = hasImuWindows
    ? computeActivityIndex({
        activeMinutes: imuActiveMin,
        sedentaryMinutes: sedentaryMin,
        lightMinutes: lightMin,
        moderateMinutes: moderateMin,
        vigorousMinutes: vigorousMin,
      })
    : null;

  const intensityDistribution: ActivityIntensityBucket[] = hasImuWindows
    ? [
        { label: "Sedentary", minutes: sedentaryMin, color: "bg-muted/40" },
        { label: "Light", minutes: lightMin, color: "bg-metric-hrv/60" },
        { label: "Moderate", minutes: moderateMin, color: "bg-quality-good" },
        { label: "Vigorous", minutes: vigorousMin, color: "bg-quality-fair" },
      ]
    : [];

  // Prefer live hardware step counter while streaming if valid, otherwise genuine persisted IMU step estimate
  let stepCount: number | null = null;
  let stepSource: ActivityData["stepSource"] = "unavailable";

  if (isStreaming && typeof liveSteps === "number" && Number.isFinite(liveSteps) && liveSteps >= 0) {
    stepCount = Math.max(imuSteps ?? 0, Math.round(liveSteps));
    stepSource = "live_firmware";
  } else if (imuSteps !== null) {
    stepCount = imuSteps;
    stepSource = "persisted_imu";
  }

  if (peakIntensity === null && isStreaming && liveActivityLevel) {
    peakIntensity = (liveActivityLevel.charAt(0).toUpperCase() +
      liveActivityLevel.slice(1)) as ActivityData["peakIntensity"];
  }

  const strain =
    scopedSessions.length > 0 ? computeDailyStrain(scopedSessions) : null;

  // Compute genuine energy ONLY from recorded ActivitySessions with stored kilojoules or valid avgHr + weightKg
  let energyKj: number | null = null;
  let energyReason: string | null = null;

  if (scopedSessions.length > 0) {
    let totalKj = 0;
    let computedSessions = 0;
    for (const s of scopedSessions) {
      if (typeof s.kilojoules === "number" && Number.isFinite(s.kilojoules) && s.kilojoules >= 0) {
        totalKj += s.kilojoules;
        computedSessions++;
      } else if (
        typeof s.avgHr === "number" &&
        Number.isFinite(s.avgHr) &&
        s.avgHr >= 25 &&
        typeof weightKg === "number" &&
        Number.isFinite(weightKg) &&
        weightKg > 0
      ) {
        totalKj += computeKilojoules(s.avgHr, s.durationMinutes, weightKg);
        computedSessions++;
      }
    }
    if (computedSessions > 0) {
      energyKj = Math.round(totalKj * 10) / 10;
    } else {
      energyReason =
        "Recorded sessions lack heart rate or body mass input required for kJ estimation";
    }
  } else {
    energyReason =
      "Unavailable: energy estimation requires recorded activity sessions with heart rate and body mass";
  }

  const energyKcal = energyKj !== null ? Math.round(energyKj / 4.184) : null;

  const isLiveHardware = isStreaming && !isSimulatorActive;
  const hasData =
    hasImuWindows ||
    scopedSessions.length > 0 ||
    stepCount !== null;

  return {
    activityIndex,
    activeMinutes,
    stepCount,
    stepSource,
    peakIntensity,
    strain,
    energyKj,
    energyKcal,
    energyReason,
    intensityDistribution,
    totalTrackedMinutes: imuTotalMin,
    samplingRateHz,
    sessionCount: scopedSessions.length,
    deviceId: resolvedDeviceId,
    isSimulated: isSimulatorActive,
    isLiveHardware,
    hasData,
  };
}

export function useActivityData(): { data: ActivityData; isLoading: boolean } {
  const deviceState = useDeviceStore((s) => s.deviceState);
  const deviceInfo = useDeviceStore((s) => s.deviceInfo);
  const isStreamingState = useDeviceStore((s) => s.isStreaming);
  const liveSteps = useMetricsStore((s) => s.liveSteps);
  const liveActivityLevel = useMetricsStore((s) => s.liveActivityLevel);
  const { profile } = useUserProfile();

  const isStreaming = isStreamingState || deviceState.connectionState === "connected";
  const scope = useMemo(
    () => resolveSourceScope({ deviceState, deviceInfo, isStreaming }),
    [deviceState, deviceInfo, isStreaming]
  );

  const [imuSamples, setImuSamples] = useState<ImuSample[]>([]);
  const [sessions, setSessions] = useState<ActivitySession[]>([]);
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

        const [todayImu, todaySessions] = await Promise.all([
          imuRepo.queryToday(repoScope),
          activityRepo.queryToday(repoScope),
        ]);

        if (!mounted) return;
        setImuSamples(todayImu);
        setSessions(todaySessions);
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
      deriveActivityData({
        imuSamples,
        sessions,
        isStreaming,
        isSimulatorActive: scope.isSimulatorActive,
        activeDeviceId: scope.activeDeviceId,
        liveSteps,
        liveActivityLevel,
        weightKg:
          typeof profile?.weightKg === "number" && Number.isFinite(profile.weightKg)
            ? profile.weightKg
            : null,
      }),
    [
      imuSamples,
      sessions,
      isStreaming,
      scope.isSimulatorActive,
      scope.activeDeviceId,
      liveSteps,
      liveActivityLevel,
      profile?.weightKg,
    ]
  );

  return { data, isLoading };
}
