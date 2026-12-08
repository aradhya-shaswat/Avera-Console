"use client";

import { MetricReadout } from "@/components/metrics/metric-card";
import { HrTrendChart } from "@/components/charts/hr-trend-chart";
import { HrvTrendChart } from "@/components/charts/hrv-trend-chart";
import { SimBadge } from "@/components/shared/badges";
import { useRecoveryData } from "@/lib/hooks/useRecoveryData";
import { useVitalsData } from "@/lib/hooks/useVitalsData";
import { useActivityData } from "@/lib/hooks/useActivityData";
import { useSleepData } from "@/lib/hooks/useSleepData";
import { formatBpm, formatPercent, formatDuration } from "@/lib/utils";

export default function OverviewPage() {
  const { data: recovery } = useRecoveryData();
  const { data: vitals } = useVitalsData();
  const { data: activity } = useActivityData();
  const { data: sleep } = useSleepData();

  const isSimulatorMode =
    vitals.isSimulatorActive || recovery.isSimulated || activity.isSimulated || sleep.isSimulated;

  const restingHrValue = recovery.restingHr ?? vitals.restingBpm;

  const morningBrief = (() => {
    if (isSimulatorMode) {
      return "Simulator stream active. Displayed live and derived values originate from deterministic simulation scenarios rather than physical wearable sensors.";
    }
    if (!recovery.hasData && !vitals.hasData && !activity.hasData) {
      return "No hardware telemetry recorded yet. Connect your AVERA device via BLE, USB Serial, or Wi-Fi in Devices to begin recording genuine physiological data.";
    }
    if (recovery.recoveryScore === null) {
      return `Recovery score unavailable (${recovery.missingInputs.slice(0, 2).join("; ")}). Showing only validated measurements recorded from your device.`;
    }
    const prvPart =
      recovery.overnightPrv !== null ? `PRV RMSSD is ${recovery.overnightPrv} ms` : "";
    const prvBasePart =
      recovery.prvDelta !== null
        ? ` (${recovery.prvDelta >= 0 ? "+" : ""}${recovery.prvDelta} ms vs personal baseline)`
        : "";
    const rhrPart =
      recovery.restingHr !== null ? ` Resting heart rate is ${recovery.restingHr} bpm.` : "";
    const sleepPart =
      sleep.hasData && sleep.totalSleepMinutes !== null
        ? ` Recorded sleep duration: ${formatDuration(sleep.totalSleepMinutes)}.`
        : "";
    return `${prvPart}${prvBasePart}.${rhrPart}${sleepPart}`.trim();
  })();

  const recoveryBadgeText =
    recovery.recoveryScore === null
      ? recovery.isStale
        ? "Stale Data"
        : recovery.hasData
        ? "Insufficient Data"
        : "Unavailable"
      : recovery.classification === "green"
      ? "Optimal"
      : recovery.classification === "yellow"
      ? "Equilibrium"
      : "Rest Required";

  return (
    <div className="flex flex-col h-full overflow-y-auto md:overflow-hidden select-none pb-24 md:pb-0">
      <div className="hidden md:flex h-16 px-6 md:px-8 border-b border-border-subtle shrink-0 items-center justify-between">
        <div className="flex items-center gap-3">
          <h1 className="text-3xl md:text-4xl font-display font-normal tracking-tight text-foreground">
            Overview
          </h1>
          {isSimulatorMode && <SimBadge />}
        </div>
        {vitals.activeDeviceId && (
          <span className="text-xs font-mono text-muted">
            DEVICE: {vitals.activeDeviceId}
          </span>
        )}
      </div>

      <div className="flex-1 flex flex-col md:grid md:grid-rows-2 min-h-0">
        <div className="golden-ratio-grid border-b border-border-subtle md:overflow-hidden md:h-full">
          <div className="p-5 md:p-8 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-border-subtle">
            <div>
              <div className="flex items-center justify-between mb-4">
                <span className="text-xs font-mono uppercase tracking-[0.2em] text-muted font-medium">
                  Recovery Index
                </span>
                <span className="text-xs font-mono tracking-widest uppercase px-2.5 py-0.5 rounded border border-border-subtle text-muted">
                  {recoveryBadgeText}
                </span>
              </div>

              <div className="flex items-baseline gap-3 my-2">
                <span className="text-6xl sm:text-7xl md:text-8xl lg:text-9xl font-display font-normal tracking-tighter text-foreground leading-none">
                  {recovery.recoveryScore ?? "—"}
                </span>
                <span className="text-xl font-mono text-muted">/ 100</span>
              </div>

              <div className="text-xs sm:text-sm font-mono text-muted mt-2">
                TARGET STRAIN:{" "}
                {recovery.recommendation ? (
                  <>
                    <span className="text-foreground font-semibold font-numeric">
                      {recovery.recommendation.min}–{recovery.recommendation.max} / 21
                    </span>{" "}
                    ({recovery.recommendation.label})
                  </>
                ) : (
                  <span className="text-foreground font-semibold font-numeric">—</span>
                )}
              </div>
            </div>

            <div className="pt-4 border-t border-border-subtle/80 mt-4 md:mt-0">
              <p className="text-xs sm:text-sm text-foreground/85 leading-relaxed font-sans line-clamp-3 sm:line-clamp-2">
                {morningBrief}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 divide-x divide-y divide-border-subtle md:h-full md:overflow-hidden">
            <MetricReadout
              label="Resting HR"
              value={restingHrValue !== null ? formatBpm(restingHrValue) : "—"}
              unit={restingHrValue !== null ? "bpm" : undefined}
              trend={
                recovery.rhrDelta !== null
                  ? recovery.rhrDelta <= 0
                    ? "down"
                    : "up"
                  : "neutral"
              }
              trendValue={
                recovery.rhrDelta !== null
                  ? `${recovery.rhrDelta <= 0 ? "" : "+"}${recovery.rhrDelta} bpm vs baseline`
                  : restingHrValue !== null
                  ? "No multi-day baseline"
                  : "Unavailable"
              }
              isSimulated={recovery.isSimulated || vitals.isSimulatorActive}
              size="md"
            />
            <MetricReadout
              label="Overnight PRV"
              value={recovery.overnightPrv ?? vitals.historicalPrvRmssd ?? "—"}
              unit={
                (recovery.overnightPrv ?? vitals.historicalPrvRmssd) !== null
                  ? "ms"
                  : undefined
              }
              trend={
                recovery.prvDelta !== null
                  ? recovery.prvDelta >= 0
                    ? "up"
                    : "down"
                  : "neutral"
              }
              trendValue={
                recovery.prvDelta !== null
                  ? `${recovery.prvDelta >= 0 ? "+" : ""}${recovery.prvDelta} ms vs baseline`
                  : (recovery.overnightPrv ?? vitals.historicalPrvRmssd) !== null
                  ? "Needs 3+ days baseline"
                  : "Unavailable"
              }
              isSimulated={recovery.isSimulated || vitals.isSimulatorActive}
              isEstimate
              size="md"
            />
            <MetricReadout
              label="Sleep Duration"
              value={
                sleep.status === "available" && sleep.totalSleepMinutes !== null
                  ? formatDuration(sleep.totalSleepMinutes)
                  : "—"
              }
              trend="neutral"
              trendValue={
                sleep.status === "available" && sleep.efficiency !== null
                  ? `Efficiency ${sleep.efficiency.toFixed(0)}%`
                  : "No sleep recorded"
              }
              isEstimate={sleep.status === "available" && sleep.isEstimate}
              isSimulated={sleep.isSimulated}
              size="md"
            />
            <MetricReadout
              label="Activity Index"
              value={activity.activityIndex !== null ? activity.activityIndex : "—"}
              unit={activity.activityIndex !== null ? "/ 100" : undefined}
              trend="neutral"
              trendValue={
                activity.stepCount !== null
                  ? `${activity.stepCount.toLocaleString()} steps`
                  : "No IMU activity"
              }
              isSimulated={activity.isSimulated}
              provenanceStatus={activity.activityIndex !== null ? "derived" : "unavailable"}
              size="md"
            />
          </div>
        </div>

        <div className="golden-ratio-grid md:overflow-hidden md:h-full flex flex-col lg:grid">
          <div className="p-5 md:p-8 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-border-subtle min-h-[280px] md:min-h-0 md:h-full min-w-0">
            <div className="flex items-center justify-between gap-2 flex-wrap mb-3 shrink-0">
              <span className="text-xs font-mono uppercase tracking-[0.2em] text-muted font-medium">
                Heart Rate Telemetry · 12h
              </span>
              <span className="text-xs font-mono text-muted text-[11px] sm:text-xs">
                {vitals.hrStats
                  ? `MIN ${vitals.hrStats.min} · PEAK ${vitals.hrStats.max} BPM`
                  : "NO RECORDS"}
              </span>
            </div>
            <div className="flex-1 w-full min-h-[220px] md:min-h-0">
              <HrTrendChart
                data={vitals.hrHistory}
                isSimulated={vitals.isSimulatorActive}
                height="100%"
              />
            </div>
          </div>

          <div className="p-5 md:p-8 flex flex-col justify-between min-h-[280px] md:min-h-0 md:h-full min-w-0">
            <div className="flex items-center justify-between gap-2 flex-wrap mb-3 shrink-0">
              <span className="text-xs font-mono uppercase tracking-[0.2em] text-muted font-medium">
                PRV History · 14d
              </span>
              <span className="text-xs font-mono text-muted text-[11px] sm:text-xs">
                {recovery.prvHistoryMean !== null
                  ? `AVG ${recovery.prvHistoryMean} ms`
                  : "INSUFFICIENT DATA"}
              </span>
            </div>
            <div className="flex-1 w-full min-h-[180px] md:min-h-0 mb-4">
              <HrvTrendChart
                data={recovery.prvHistory}
                baseline={recovery.prvBaseline?.mean}
                isSimulated={recovery.isSimulated}
                height="100%"
              />
            </div>

            <div className="pt-3 border-t border-border-subtle grid grid-cols-2 divide-x divide-border-subtle text-center shrink-0">
              <div className="px-2">
                <span className="text-xs font-mono uppercase tracking-wider text-muted block">
                  Live SpO₂ {vitals.provenance.spO2.isSimulated ? "[SIM]" : ""}
                </span>
                <span className="font-numeric text-base font-medium text-foreground">
                  {vitals.provenance.spO2.isValid && vitals.spO2 !== null
                    ? `${formatPercent(vitals.spO2, 1)}%`
                    : vitals.provenance.spO2.status === "invalid"
                    ? "Invalid"
                    : vitals.provenance.spO2.status === "stale"
                    ? "Stale"
                    : "—"}
                </span>
              </div>
              <div className="px-2">
                <span className="text-xs font-mono uppercase tracking-wider text-muted block">
                  Live Skin Temp {vitals.provenance.skinTemp.isSimulated ? "[SIM]" : ""}
                </span>
                <span className="font-numeric text-base font-medium text-foreground">
                  {vitals.provenance.skinTemp.isValid && vitals.skinTempCelsius !== null
                    ? `${vitals.skinTempCelsius.toFixed(1)}°C`
                    : vitals.provenance.skinTemp.status === "stale"
                    ? "Stale"
                    : "—"}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
