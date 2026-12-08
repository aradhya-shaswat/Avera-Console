"use client";

import { MetricReadout, MetricRow } from "@/components/metrics/metric-card";
import { HrvTrendChart } from "@/components/charts/hrv-trend-chart";
import { EmptyState } from "@/components/shared/empty-state";
import { SimBadge } from "@/components/shared/badges";
import { useRecoveryData } from "@/lib/hooks/useRecoveryData";

export default function RecoveryPage() {
  const { data, isLoading } = useRecoveryData();

  if (!isLoading && !data.hasData) {
    return (
      <div className="flex flex-col h-full select-none pb-20 md:pb-0">
        <div className="hidden md:flex h-16 px-6 md:px-8 border-b border-border-subtle shrink-0 items-center justify-between">
          <h1 className="text-3xl md:text-4xl font-display font-normal tracking-tight text-foreground">
            Recovery
          </h1>
        </div>
        <div className="flex-1 flex items-center justify-center p-6">
          <EmptyState
            title="No Recovery Data Recorded"
            description="Recovery readiness requires persisted daily summaries with valid overnight PRV and resting heart rate from your AVERA device."
          />
        </div>
      </div>
    );
  }

  const heroStatusLabel =
    data.recoveryScore === null
      ? data.isStale
        ? "Stale Summary"
        : "Insufficient Data"
      : data.classification === "green"
      ? "Optimal Tone"
      : data.classification === "yellow"
      ? "Equilibrium"
      : "Rest Required";

  const recoveryNarrative = (() => {
    if (data.recoveryScore === null) {
      return `Score withheld: missing or insufficient inputs (${data.missingInputs.join(", ")}).`;
    }
    if (data.isStale) {
      return `Latest daily summary (${data.latestDate}) is older than 48 hours and marked stale.`;
    }
    const parts: string[] = [
      `Derived from ${data.contributors.join(", ")} recorded for ${data.latestDate}.`,
    ];
    if (data.prvDelta !== null) {
      parts.push(
        `PRV is ${data.prvDelta >= 0 ? "+" : ""}${data.prvDelta} ms vs ${data.prvBaseline?.sampleCount}-day baseline.`
      );
    }
    if (data.rhrDelta !== null) {
      parts.push(
        `Resting HR is ${data.rhrDelta <= 0 ? "" : "+"}${data.rhrDelta} bpm vs ${data.rhrBaseline?.sampleCount}-day baseline.`
      );
    }
    return parts.join(" ");
  })();

  return (
    <div className="flex flex-col h-full overflow-y-auto md:overflow-hidden select-none pb-24 md:pb-0">
      <div className="hidden md:flex h-16 px-6 md:px-8 border-b border-border-subtle shrink-0 items-center justify-between">
        <div className="flex items-center gap-3">
          <h1 className="text-3xl md:text-4xl font-display font-normal tracking-tight text-foreground">
            Recovery
          </h1>
          {data.isSimulated && <SimBadge />}
        </div>
        {data.latestDate && (
          <span className="text-xs font-mono text-muted">
            SUMMARY DATE: {data.latestDate}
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
                  {heroStatusLabel}
                </span>
              </div>

              <div className="flex items-baseline gap-3 my-2">
                <span className="text-6xl sm:text-7xl md:text-8xl lg:text-9xl font-display font-normal tracking-tighter text-foreground leading-none">
                  {data.recoveryScore ?? "—"}
                </span>
                <span className="text-xl font-mono text-muted">/ 100</span>
              </div>

              <p className="text-xs sm:text-sm text-foreground/85 leading-relaxed font-sans max-w-xl line-clamp-3 sm:line-clamp-2 mt-3">
                {recoveryNarrative}
              </p>
            </div>

            <div className="pt-4 border-t border-border-subtle/80 flex items-baseline justify-between text-xs sm:text-sm font-mono mt-4 md:mt-0 flex-wrap gap-2">
              <span className="text-muted uppercase tracking-[0.18em]">
                Cardiovascular Target
              </span>
              {data.recommendation ? (
                <div className="flex items-baseline gap-2">
                  <span className="font-semibold font-numeric text-foreground text-base">
                    {data.recommendation.min}–{data.recommendation.max}
                  </span>
                  <span className="text-muted">
                    / 21 Strain ({data.recommendation.label})
                  </span>
                </div>
              ) : (
                <span className="text-muted">Unavailable (no recovery score)</span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 divide-x divide-y divide-border-subtle md:h-full md:overflow-hidden">
            <MetricReadout
              label="Overnight PRV"
              value={data.overnightPrv ?? "—"}
              unit={data.overnightPrv !== null ? "ms RMSSD" : undefined}
              trend={
                data.prvDelta !== null
                  ? data.prvDelta >= 0
                    ? "up"
                    : "down"
                  : "neutral"
              }
              trendValue={
                data.prvDelta !== null
                  ? `${data.prvDelta >= 0 ? "+" : ""}${data.prvDelta} ms vs baseline`
                  : data.overnightPrv !== null
                  ? "No personal baseline yet"
                  : "Unavailable"
              }
              isSimulated={data.isSimulated}
              isStale={data.isStale}
              size="md"
            />
            <MetricReadout
              label="Resting HR"
              value={data.restingHr ?? "—"}
              unit={data.restingHr !== null ? "bpm" : undefined}
              trend={
                data.rhrDelta !== null
                  ? data.rhrDelta <= 0
                    ? "down"
                    : "up"
                  : "neutral"
              }
              trendValue={
                data.rhrDelta !== null
                  ? `${data.rhrDelta <= 0 ? "" : "+"}${data.rhrDelta} bpm vs baseline`
                  : data.restingHr !== null
                  ? "No personal baseline yet"
                  : "Unavailable"
              }
              isSimulated={data.isSimulated}
              isStale={data.isStale}
              size="md"
            />
            <MetricReadout
              label="Sleep Factor"
              value={data.sleepScore ?? "—"}
              unit={data.sleepScore !== null ? "/ 100" : undefined}
              trend="neutral"
              trendValue={
                data.sleepScore !== null
                  ? "Derived from SleepSession"
                  : "No sleep session recorded"
              }
              isSimulated={data.isSimulated}
              size="md"
            />
            <MetricReadout
              label="Prior Day Activity"
              value={data.previousActivityIndex ?? "—"}
              unit={data.previousActivityIndex !== null ? "/ 100" : undefined}
              trend="neutral"
              trendValue={
                data.previousActivityIndex !== null
                  ? "Previous day summary"
                  : "No prior day summary"
              }
              isSimulated={data.isSimulated}
              size="md"
            />
          </div>
        </div>

        <div className="golden-ratio-grid md:overflow-hidden md:h-full min-h-0 flex flex-col lg:grid">
          <div className="p-5 md:p-8 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-border-subtle min-h-[280px] md:min-h-0 md:h-full min-w-0">
            <div className="flex items-center justify-between gap-2 flex-wrap mb-3 shrink-0">
              <span className="text-xs font-mono uppercase tracking-[0.2em] text-muted font-medium">
                PRV RMSSD Distribution · 14d
              </span>
              <span className="text-xs font-mono text-muted text-[11px] sm:text-xs">
                {data.prvBaseline
                  ? `BASELINE ${data.prvBaseline.mean} ms (${data.prvBaseline.sampleCount}d)`
                  : "NO BASELINE"}
              </span>
            </div>
            <div className="flex-1 w-full min-h-[220px] md:min-h-0">
              <HrvTrendChart
                data={data.prvHistory}
                baseline={data.prvBaseline?.mean}
                isSimulated={data.isSimulated}
                height="100%"
              />
            </div>
          </div>

          <div className="p-5 md:p-8 flex flex-col justify-start">
            <div>
              <div className="flex items-center justify-between mb-4">
                <span className="text-xs font-mono uppercase tracking-[0.2em] text-muted font-medium">
                  Input Provenance & Baselines
                </span>
              </div>

              <div className="space-y-1.5">
                <MetricRow
                  label="Overnight PRV Input"
                  value={data.overnightPrv !== null ? `${data.overnightPrv} ms` : "Missing"}
                />
                <MetricRow
                  label="Resting HR Input"
                  value={data.restingHr !== null ? `${data.restingHr} bpm` : "Missing"}
                />
                <MetricRow
                  label="Sleep Session Input"
                  value={data.sleepScore !== null ? `${data.sleepScore} / 100` : "No sleep session"}
                />
                <MetricRow
                  label="Personal PRV Baseline"
                  value={
                    data.prvBaseline
                      ? `${data.prvBaseline.mean} ± ${data.prvBaseline.sd} ms`
                      : "Insufficient (< 3 days)"
                  }
                />
                <MetricRow
                  label="Blood Oxygen (SpO₂)"
                  value={data.spO2 !== null ? `${data.spO2}%` : "Unavailable"}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
