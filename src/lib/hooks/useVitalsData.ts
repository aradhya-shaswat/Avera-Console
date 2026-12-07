"use client";

import { useEffect, useMemo, useState } from "react";
import {
  heartRateRepo,
  pulseIntervalRepo,
  skinTemperatureRepo,
  spO2Repo,
} from "@/lib/db/client/repositories";
import { useMetricsStore, useDeviceStore } from "@/store";
import { computeRestingHr } from "@/lib/analytics/heart-rate";
import { computeRmssd } from "@/lib/analytics/hrv";
import type {
  DataSource,
  HeartRateRecord,
  SkinTemperatureRecord,
  SpO2Record,
  SignalQuality,
} from "@/lib/contracts/measurement";
import {
  resolveLiveMetric,
  resolveHistoricalMetric,
  resolveSourceScope,
  DEFAULT_LIVE_STALE_MS,
  SLOW_SENSOR_STALE_MS,
  type MetricProvenance,
} from "@/lib/contracts/provenance";

export interface HrHistoryPoint {
  timestamp: number;
  bpm: number;
  source: DataSource;
  deviceId: string;
}

export interface VitalsData {
  currentBpm: number | null;
  restingBpm: number | null;
  prvRmssd: number | null;
  spO2: number | null;
  skinTempCelsius: number | null;
  historicalSkinTempCelsius: number | null;
  historicalSpO2Percent: number | null;
  historicalPrvRmssd: number | null;
  motionStatus: "Still" | "Active" | null;
  fingerDetected: boolean | null;
  steps: number | null;
  hrConfidence: number | null;
  signalQuality: "good" | "fair" | "poor" | "invalid";
  rawSignalQuality: SignalQuality;
  hrHistory: HrHistoryPoint[];
  hrStats: { min: number; max: number; mean: number } | null;
  isConnected: boolean;
  isStreaming: boolean;
  isSimulatorActive: boolean;
  activeDeviceId: string | null;
  hasLiveData: boolean;
  hasHistoricalData: boolean;
  hasData: boolean;
  provenance: {
    hr: MetricProvenance<number>;
    restingHr: MetricProvenance<number>;
    prv: MetricProvenance<number>;
    spO2: MetricProvenance<number>;
    skinTemp: MetricProvenance<number>;
    historicalSkinTemp: MetricProvenance<number>;
    motion: MetricProvenance<string>;
  };
}

export interface DeriveVitalsInput {
  now: number;
  isConnected: boolean;
  isStreaming: boolean;
  isSimulatorActive: boolean;
  activeDeviceId: string | null;
  liveMetrics: {
    liveDeviceId: string | null;
    liveSource: DataSource | null;
    liveHr: number | null;
    liveHrAt: number | null;
    liveHrSource: DataSource | null;
    liveHrConfidence: number | null;
    liveSpO2: number | null;
    liveSpO2At: number | null;
    liveSpO2Source: DataSource | null;
    liveSkinTemp: number | null;
    liveSkinTempAt: number | null;
    liveSkinTempSource: DataSource | null;
    liveMotionStatus: "Still" | "Active" | null;
    liveMotionAt: number | null;
    liveSteps: number | null;
    liveFingerDetected: boolean | null;
    liveSignalQuality: SignalQuality;
    livePrv: number | null;
    livePrvAt: number | null;
    livePrvSource: DataSource | null;
    recentHeartRate: HeartRateRecord[];
  };
  persistedHr: HeartRateRecord[];
  latestSkinTemp: SkinTemperatureRecord | null;
  latestSpO2: SpO2Record | null;
  persistedPrvRmssd: { value: number; timestamp: number; source: DataSource; deviceId: string } | null;
}

function selectPrimaryHardwareDeviceId<T extends { deviceId: string; source: DataSource }>(
  records: T[]
): string | null {
  for (let i = records.length - 1; i >= 0; i--) {
    if (records[i].source !== "simulator" && records[i].deviceId) {
      return records[i].deviceId;
    }
  }
  return null;
}

export function deriveVitalsData(input: DeriveVitalsInput): VitalsData {
  const {
    now,
    isConnected,
    isStreaming,
    isSimulatorActive,
    activeDeviceId,
    liveMetrics,
    persistedHr,
    latestSkinTemp,
    latestSpO2,
    persistedPrvRmssd,
  } = input;

  const sourceFilteredHr = persistedHr.filter((r) => {
    if (!Number.isFinite(r.bpm) || !Number.isFinite(r.timestamp) || r.bpm < 20 || r.bpm > 300) {
      return false;
    }
    return isSimulatorActive ? r.source === "simulator" : r.source !== "simulator";
  });

  const resolvedHistoryDeviceId =
    activeDeviceId ??
    (isSimulatorActive ? "sim-aevra-001" : selectPrimaryHardwareDeviceId(sourceFilteredHr));

  const deviceScopedHr = resolvedHistoryDeviceId
    ? sourceFilteredHr.filter((r) => r.deviceId === resolvedHistoryDeviceId)
    : sourceFilteredHr;

  const validLiveBuffer = liveMetrics.recentHeartRate.filter((r) => {
    if (!Number.isFinite(r.bpm) || !Number.isFinite(r.timestamp) || r.bpm < 20 || r.bpm > 300) {
      return false;
    }
    if (isSimulatorActive && r.source !== "simulator") return false;
    if (!isSimulatorActive && r.source === "simulator") return false;
    if (resolvedHistoryDeviceId && r.deviceId !== resolvedHistoryDeviceId) return false;
    return true;
  });

  const mergedMap = new Map<string, HeartRateRecord>();
  for (const r of deviceScopedHr) mergedMap.set(r.id, r);
  for (const r of validLiveBuffer) mergedMap.set(r.id, r);

  const mergedHrRecords = Array.from(mergedMap.values()).sort((a, b) => a.timestamp - b.timestamp);
  const hrHistory: HrHistoryPoint[] = mergedHrRecords.map((r) => ({
    timestamp: r.timestamp,
    bpm: r.bpm,
    source: r.source,
    deviceId: r.deviceId,
  }));

  const hrStats =
    hrHistory.length > 0
      ? {
          min: Math.min(...hrHistory.map((h) => h.bpm)),
          max: Math.max(...hrHistory.map((h) => h.bpm)),
          mean: Math.round(hrHistory.reduce((s, h) => s + h.bpm, 0) / hrHistory.length),
        }
      : null;

  const computedRestingHr =
    mergedHrRecords.length >= 5 ? computeRestingHr(mergedHrRecords) : null;
  const lastHistHr = mergedHrRecords[mergedHrRecords.length - 1] ?? null;

  // Live vs historical provenance (NEVER substitute historical HR into live HR)
  const opticalInvalid =
    liveMetrics.liveFingerDetected === false || liveMetrics.liveSignalQuality === "invalid";

  const hrProv = resolveLiveMetric<number>({
    value: liveMetrics.liveHr,
    unit: "bpm",
    source: liveMetrics.liveHrSource ?? liveMetrics.liveSource ?? "none",
    deviceId: liveMetrics.liveDeviceId ?? resolvedHistoryDeviceId,
    timestamp: liveMetrics.liveHrAt,
    isStreaming,
    isExplicitlyInvalid: isStreaming && opticalInvalid && liveMetrics.liveHr === null,
    signalQuality: isStreaming ? liveMetrics.liveSignalQuality : undefined,
    staleAfterMs: DEFAULT_LIVE_STALE_MS,
    now,
    reason:
      liveMetrics.liveFingerDetected === false
        ? "No optical contact / finger removed"
        : undefined,
  });

  const spO2Prov = resolveLiveMetric<number>({
    value: liveMetrics.liveSpO2,
    unit: "%",
    source: liveMetrics.liveSpO2Source ?? liveMetrics.liveSource ?? "none",
    deviceId: liveMetrics.liveDeviceId ?? resolvedHistoryDeviceId,
    timestamp: liveMetrics.liveSpO2At,
    isStreaming,
    isExplicitlyInvalid: isStreaming && liveMetrics.liveFingerDetected === false && liveMetrics.liveSpO2 === null,
    staleAfterMs: DEFAULT_LIVE_STALE_MS,
    now,
    isDerived: true,
    reason:
      liveMetrics.liveFingerDetected === false
        ? "No optical contact / finger removed"
        : undefined,
  });

  // TMP117 skin contact temperature operates independently of MAX30102 optical contact
  const skinTempProv = resolveLiveMetric<number>({
    value: liveMetrics.liveSkinTemp,
    unit: "°C",
    source: liveMetrics.liveSkinTempSource ?? liveMetrics.liveSource ?? "none",
    deviceId: liveMetrics.liveDeviceId ?? resolvedHistoryDeviceId,
    timestamp: liveMetrics.liveSkinTempAt,
    isStreaming,
    staleAfterMs: SLOW_SENSOR_STALE_MS,
    now,
  });

  const prvProv = resolveLiveMetric<number>({
    value: liveMetrics.livePrv,
    unit: "ms",
    source: liveMetrics.livePrvSource ?? liveMetrics.liveSource ?? "none",
    deviceId: liveMetrics.liveDeviceId ?? resolvedHistoryDeviceId,
    timestamp: liveMetrics.livePrvAt,
    isStreaming,
    isExplicitlyInvalid: isStreaming && opticalInvalid && liveMetrics.livePrv === null,
    staleAfterMs: SLOW_SENSOR_STALE_MS,
    now,
    isDerived: true,
  });

  const motionProv = resolveLiveMetric<string>({
    value: liveMetrics.liveMotionStatus,
    unit: null,
    source: liveMetrics.liveSource ?? "none",
    deviceId: liveMetrics.liveDeviceId ?? resolvedHistoryDeviceId,
    timestamp: liveMetrics.liveMotionAt,
    isStreaming,
    staleAfterMs: DEFAULT_LIVE_STALE_MS,
    now,
  });

  const restingHrProv = resolveHistoricalMetric<number>({
    value: computedRestingHr,
    unit: "bpm",
    source: lastHistHr?.source ?? "none",
    deviceId: lastHistHr?.deviceId ?? resolvedHistoryDeviceId,
    timestamp: lastHistHr?.timestamp ?? null,
    isDerived: true,
    reason:
      mergedHrRecords.length < 5
        ? "Insufficient recorded HR samples (requires at least 5 valid samples)"
        : undefined,
  });

  const scopedLatestTemp =
    latestSkinTemp &&
    (isSimulatorActive
      ? latestSkinTemp.source === "simulator"
      : latestSkinTemp.source !== "simulator") &&
    (!resolvedHistoryDeviceId || latestSkinTemp.deviceId === resolvedHistoryDeviceId)
      ? latestSkinTemp
      : null;

  const historicalSkinTempProv = resolveHistoricalMetric<number>({
    value: scopedLatestTemp?.celsius ?? null,
    unit: "°C",
    source: scopedLatestTemp?.source ?? "none",
    deviceId: scopedLatestTemp?.deviceId ?? resolvedHistoryDeviceId,
    timestamp: scopedLatestTemp?.timestamp ?? null,
  });

  const scopedLatestSpO2 =
    latestSpO2 &&
    (isSimulatorActive ? latestSpO2.source === "simulator" : latestSpO2.source !== "simulator") &&
    (!resolvedHistoryDeviceId || latestSpO2.deviceId === resolvedHistoryDeviceId)
      ? latestSpO2
      : null;

  const qualityMapped: VitalsData["signalQuality"] = !isStreaming
    ? "invalid"
    : liveMetrics.liveSignalQuality === "excellent" ||
      liveMetrics.liveSignalQuality === "good"
    ? "good"
    : liveMetrics.liveSignalQuality === "fair"
    ? "fair"
    : liveMetrics.liveSignalQuality === "poor"
    ? "poor"
    : "invalid";

  const hasLiveData =
    hrProv.isValid ||
    spO2Prov.isValid ||
    skinTempProv.isValid ||
    prvProv.isValid ||
    motionProv.isValid;

  const hasHistoricalData =
    hrHistory.length > 0 ||
    historicalSkinTempProv.isValid ||
    scopedLatestSpO2 !== null ||
    persistedPrvRmssd !== null;

  return {
    currentBpm: hrProv.isValid ? hrProv.value : null,
    restingBpm: restingHrProv.isValid ? restingHrProv.value : null,
    prvRmssd: prvProv.isValid ? prvProv.value : null,
    spO2: spO2Prov.isValid ? spO2Prov.value : null,
    skinTempCelsius: skinTempProv.isValid ? skinTempProv.value : null,
    historicalSkinTempCelsius: historicalSkinTempProv.isValid
      ? historicalSkinTempProv.value
      : null,
    historicalSpO2Percent: scopedLatestSpO2?.percent ?? null,
    historicalPrvRmssd: persistedPrvRmssd?.value ?? null,
    motionStatus:
      motionProv.isValid && (motionProv.value === "Still" || motionProv.value === "Active")
        ? motionProv.value
        : null,
    fingerDetected: isStreaming ? liveMetrics.liveFingerDetected : null,
    steps: isStreaming ? liveMetrics.liveSteps : null,
    hrConfidence: isStreaming ? liveMetrics.liveHrConfidence : null,
    signalQuality: qualityMapped,
    rawSignalQuality: isStreaming ? liveMetrics.liveSignalQuality : "invalid",
    hrHistory,
    hrStats,
    isConnected,
    isStreaming,
    isSimulatorActive,
    activeDeviceId: resolvedHistoryDeviceId,
    hasLiveData,
    hasHistoricalData,
    hasData: hasLiveData || hasHistoricalData,
    provenance: {
      hr: hrProv,
      restingHr: restingHrProv,
      prv: prvProv,
      spO2: spO2Prov,
      skinTemp: skinTempProv,
      historicalSkinTemp: historicalSkinTempProv,
      motion: motionProv,
    },
  };
}

export function useVitalsData(): { data: VitalsData; isLoading: boolean } {
  const liveDeviceId = useMetricsStore((s) => s.liveDeviceId);
  const liveSource = useMetricsStore((s) => s.liveSource);
  const liveHr = useMetricsStore((s) => s.liveHr);
  const liveHrAt = useMetricsStore((s) => s.liveHrAt);
  const liveHrSource = useMetricsStore((s) => s.liveHrSource);
  const liveHrConfidence = useMetricsStore((s) => s.liveHrConfidence);
  const liveSpO2 = useMetricsStore((s) => s.liveSpO2);
  const liveSpO2At = useMetricsStore((s) => s.liveSpO2At);
  const liveSpO2Source = useMetricsStore((s) => s.liveSpO2Source);
  const liveSkinTemp = useMetricsStore((s) => s.liveSkinTemp);
  const liveSkinTempAt = useMetricsStore((s) => s.liveSkinTempAt);
  const liveSkinTempSource = useMetricsStore((s) => s.liveSkinTempSource);
  const liveMotionStatus = useMetricsStore((s) => s.liveMotionStatus);
  const liveMotionAt = useMetricsStore((s) => s.liveMotionAt);
  const liveFingerDetected = useMetricsStore((s) => s.liveFingerDetected);
  const liveSteps = useMetricsStore((s) => s.liveSteps);
  const liveSignalQuality = useMetricsStore((s) => s.liveSignalQuality);
  const livePrv = useMetricsStore((s) => s.livePrv);
  const livePrvAt = useMetricsStore((s) => s.livePrvAt);
  const livePrvSource = useMetricsStore((s) => s.livePrvSource);
  const recentHeartRate = useMetricsStore((s) => s.recentHeartRate);

  const deviceState = useDeviceStore((s) => s.deviceState);
  const deviceInfo = useDeviceStore((s) => s.deviceInfo);
  const isStreamingState = useDeviceStore((s) => s.isStreaming);
  const isConnected = deviceState.connectionState === "connected";
  const isStreaming = isStreamingState || isConnected;

  const scope = useMemo(
    () => resolveSourceScope({ deviceState, deviceInfo, isStreaming }),
    [deviceState, deviceInfo, isStreaming]
  );

  const [persistedHr, setPersistedHr] = useState<HeartRateRecord[]>([]);
  const [latestSkinTemp, setLatestSkinTemp] = useState<SkinTemperatureRecord | null>(null);
  const [latestSpO2, setLatestSpO2] = useState<SpO2Record | null>(null);
  const [persistedPrv, setPersistedPrv] =
    useState<DeriveVitalsInput["persistedPrvRmssd"]>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    if (!isStreaming) return;
    const id = setInterval(() => setNowTick(Date.now()), 5000);
    return () => clearInterval(id);
  }, [isStreaming]);

  useEffect(() => {
    let mounted = true;

    async function loadCache() {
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

        const end = Date.now();
        const start12h = end - 12 * 3600000;

        const [recentHr, latestTemp, latestO2, piRecords] = await Promise.all([
          heartRateRepo.queryRange(start12h, end, repoScope),
          skinTemperatureRepo.queryLatest(repoScope),
          spO2Repo.queryLatest(repoScope),
          pulseIntervalRepo.queryRange(start12h, end, repoScope),
        ]);

        if (!mounted) return;
        setPersistedHr(recentHr);
        setLatestSkinTemp(latestTemp ?? null);
        setLatestSpO2(latestO2 ?? null);

        const cleanPi = piRecords.filter(
          (p) => !p.artifactFlag && Number.isFinite(p.intervalMs) && p.intervalMs >= 200 && p.intervalMs <= 3000
        );
        if (cleanPi.length >= 5) {
          const rmssd = computeRmssd(cleanPi.map((p) => p.intervalMs));
          const latestPi = cleanPi[cleanPi.length - 1];
          setPersistedPrv(
            rmssd !== null
              ? {
                  value: Math.round(rmssd),
                  timestamp: latestPi.timestamp,
                  source: latestPi.source,
                  deviceId: latestPi.deviceId,
                }
              : null
          );
        } else {
          setPersistedPrv(null);
        }
      } finally {
        if (mounted) setIsLoading(false);
      }
    }

    loadCache();
    return () => {
      mounted = false;
    };
  }, [scope.activeDeviceId, scope.includeSimulator, scope.isSimulatorActive]);

  const data = useMemo(
    () =>
      deriveVitalsData({
        now: isStreaming ? Math.max(nowTick, liveHrAt ?? 0, liveSkinTempAt ?? 0, liveSpO2At ?? 0) : nowTick,
        isConnected,
        isStreaming,
        isSimulatorActive: scope.isSimulatorActive,
        activeDeviceId: scope.activeDeviceId,
        liveMetrics: {
          liveDeviceId,
          liveSource,
          liveHr,
          liveHrAt,
          liveHrSource,
          liveHrConfidence,
          liveSpO2,
          liveSpO2At,
          liveSpO2Source,
          liveSkinTemp,
          liveSkinTempAt,
          liveSkinTempSource,
          liveMotionStatus,
          liveMotionAt,
          liveSteps,
          liveFingerDetected,
          liveSignalQuality,
          livePrv,
          livePrvAt,
          livePrvSource,
          recentHeartRate,
        },
        persistedHr,
        latestSkinTemp,
        latestSpO2,
        persistedPrvRmssd: persistedPrv,
      }),
    [
      nowTick,
      isConnected,
      isStreaming,
      scope.isSimulatorActive,
      scope.activeDeviceId,
      liveDeviceId,
      liveSource,
      liveHr,
      liveHrAt,
      liveHrSource,
      liveHrConfidence,
      liveSpO2,
      liveSpO2At,
      liveSpO2Source,
      liveSkinTemp,
      liveSkinTempAt,
      liveSkinTempSource,
      liveMotionStatus,
      liveMotionAt,
      liveSteps,
      liveFingerDetected,
      liveSignalQuality,
      livePrv,
      livePrvAt,
      livePrvSource,
      recentHeartRate,
      persistedHr,
      latestSkinTemp,
      latestSpO2,
      persistedPrv,
    ]
  );

  return { data, isLoading };
}
