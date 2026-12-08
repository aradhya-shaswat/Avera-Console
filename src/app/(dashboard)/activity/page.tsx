"use client";

import { MetricReadout, MetricRow } from "@/components/metrics/metric-card";
import { EmptyState } from "@/components/shared/empty-state";
import { SimBadge } from "@/components/shared/badges";
import { useActivityData } from "@/lib/hooks/useActivityData";
import { formatDuration } from "@/lib/utils";

export default function ActivityPage() {
  const { data, isLoading } = useActivityData();

  if (!isLoading && !data.hasData) {
    return (
      <div className="flex flex-col h-full select-none pb-20 md:pb-0">
        <div className="hidden md:flex h-16 px-6 md:px-8 border-b border-border-subtle shrink-0 items-center justify-between">
          <h1 className="text-3xl md:text-4xl font-display font-normal tracking-tight text-foreground">
            Activity
          </h1>
        </div>
        <div className="flex-1 flex items-center justify-center p-6">
          <EmptyState
            title="No Activity Data Recorded"
            description="Connect your AVERA wearable to collect three-axis ADXL345 accelerometer samples and movement sessions."
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto md:overflow-hidden select-none pb-24 md:pb-0">
      <div className="hidden md:flex h-16 px-6 md:px-8 border-b border-border-subtle shrink-0 items-center justify-between">
        <div className="flex items-center gap-3">
          <h1 className="text-3xl md:text-4xl font-display font-normal tracking-tight text-foreground">
            Activity
          </h1>
          {data.isSimulated && <SimBadge />}
        </div>
        {data.deviceId && (
          <span className="text-xs font-mono text-muted">DEVICE: {data.deviceId}</span>
        )}
      </div>

      <div className="flex-1 flex flex-col md:grid md:grid-rows-2 min-h-0">
        <div className="golden-ratio-grid border-b border-border-subtle md:overflow-hidden md:h-full">
          <div className="p-5 md:p-8 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-border-subtle">
            <div>
              <div className="flex items-center justify-between mb-4">
                <span className="text-xs font-mono uppercase tracking-[0.2em] text-muted font-medium">
                  Activity Index
                </span>
                <span className="text-xs font-mono tracking-widest uppercase px-2.5 py-0.5 rounded border border-border-subtle text-muted">
                  {data.activityIndex === null
                    ? "Insufficient IMU"
                    : data.activityIndex >= 60
                    ? "Vigorous Load"
                    : data.activityIndex >= 30
                    ? "Moderate Activity"
                    : "Light Day"}
                </span>
              </div>

              <div className="flex items-baseline gap-3 my-2">
                <span className="text-6xl sm:text-7xl md:text-8xl lg:text-9xl font-display font-normal tracking-tighter text-foreground leading-none">
                  {data.activityIndex ?? "—"}
                </span>
                <span className="text-xl font-mono text-muted">/ 100</span>
              </div>

              <div className="text-xs sm:text-sm font-mono text-muted mt-2">
                ACTIVE TIME:{" "}
                <span className="text-foreground font-semibold font-numeric">
                  {data.activeMinutes !== null ? formatDuration(data.activeMinutes) : "—"}
                </span>{" "}
                {data.totalTrackedMinutes > 0
                  ? `· ${data.totalTrackedMinutes}m IMU tracked`
                  : "· Awaiting IMU windows"}
              </div>
            </div>

            <div className="pt-4 border-t border-border-subtle/80 mt-4 md:mt-0">
              <p className="text-xs sm:text-sm text-foreground/85 leading-relaxed font-sans">
                Activity index and zone minutes are derived strictly from recorded ADXL345 accelerometer windows using their stored sampling frequency.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 divide-x divide-y divide-border-subtle md:h-full md:overflow-hidden">
            <MetricReadout
              label="Active Minutes"
              value={data.activeMinutes ?? "—"}
              unit={data.activeMinutes !== null ? "min" : undefined}
              trend="neutral"
              trendValue={
                data.totalTrackedMinutes > 0
                  ? `From ${data.totalTrackedMinutes}m tracked IMU`
                  : data.sessionCount > 0
                  ? `From ${data.sessionCount} session(s)`
                  : "Unavailable"
              }
              isSimulated={data.isSimulated}
              size="md"
            />
            <MetricReadout
              label="Step Count"
              value={data.stepCount !== null ? data.stepCount.toLocaleString() : "—"}
              unit={data.stepCount !== null ? "steps" : undefined}
              trend="neutral"
              trendValue={
                data.stepSource === "live_firmware"
                  ? "Live ADXL345 counter"
                  : data.stepSource === "persisted_imu"
                  ? "Persisted IMU est · upper arm"
                  : "Unavailable"
              }
              isEstimate={data.stepSource === "persisted_imu"}
              isSimulated={data.isSimulated}
              size="md"
            />
            <MetricReadout
              label="Peak Intensity"
              value={data.peakIntensity ?? "—"}
              trend="neutral"
              trendValue={
                data.peakIntensity !== null ? "Accel magnitude variance" : "Unavailable"
              }
              isSimulated={data.isSimulated}
              size="md"
            />
            <MetricReadout
              label="Energy Expenditure"
              value={data.energyKj !== null ? data.energyKj.toFixed(1) : "—"}
              unit={data.energyKj !== null ? "kJ" : undefined}
              trend="neutral"
              trendValue={
                data.energyKcal !== null
                  ? `≈ ${data.energyKcal} kcal`
                  : "Requires session HR & mass"
              }
              isSimulated={data.isSimulated}
              size="md"
            />
          </div>
        </div>

        <div className="golden-ratio-grid md:overflow-hidden md:h-full min-h-0 flex flex-col lg:grid">
          <div className="p-5 md:p-8 flex flex-col justify-start border-b lg:border-b-0 lg:border-r border-border-subtle">
            <div>
              <div className="flex items-center justify-between gap-2 flex-wrap mb-4">
                <span className="text-xs font-mono uppercase tracking-[0.2em] text-muted font-medium">
                  Activity Classification
                </span>
                <span className="text-xs font-mono text-muted text-[11px] sm:text-xs">
                  {data.totalTrackedMinutes > 0
                    ? `${formatDuration(data.totalTrackedMinutes)} RECORDED`
                    : "NO IMU WINDOWS"}
                </span>
              </div>

              {data.intensityDistribution.length > 0 && data.totalTrackedMinutes > 0 ? (
                <>
                  <div className="flex h-5 rounded-none overflow-hidden gap-1 mb-5 bg-surface-raised/40">
                    {data.intensityDistribution.map((d) => (
                      <div
                        key={d.label}
                        className={d.color}
                        style={{ width: `${(d.minutes / data.totalTrackedMinutes) * 100}%` }}
                        title={`${d.label}: ${formatDuration(d.minutes)}`}
                      />
                    ))}
                  </div>

                  <div className="space-y-1.5 pt-1">
                    {data.intensityDistribution.map((d) => (
                      <div
                        key={d.label}
                        className="flex items-center justify-between text-xs sm:text-sm font-mono py-1.5 border-b border-border-subtle/50 last:border-0"
                      >
                        <div className="flex items-center gap-2.5">
                          <span className={`h-2.5 w-2.5 rounded-full ${d.color}`} />
                          <span className="text-foreground">{d.label}</span>
                        </div>
                        <span className="font-numeric text-foreground font-medium w-20 text-right">
                          {d.minutes} min
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="py-12 text-center text-xs font-mono text-muted border border-border-subtle/60 rounded">
                  Insufficient stored IMU samples to classify intensity zones.
                </div>
              )}
            </div>
          </div>

          <div className="p-5 md:p-8 flex flex-col justify-start">
            <div>
              <div className="flex items-center justify-between mb-4">
                <span className="text-xs font-mono uppercase tracking-[0.2em] text-muted font-medium">
                  Telemetry Provenance
                </span>
              </div>

              <div className="space-y-1.5">
                <MetricRow
                  label="Stored IMU Rate"
                  value={data.samplingRateHz !== null ? `${data.samplingRateHz}` : "Unavailable"}
                  unit={data.samplingRateHz !== null ? "Hz" : undefined}
                />
                <MetricRow
                  label="Recorded Sessions"
                  value={`${data.sessionCount}`}
                />
                <MetricRow
                  label="Daily Strain"
                  value={data.strain !== null ? `${data.strain} / 21` : "Unavailable"}
                />
                <MetricRow
                  label="Energy Expenditure"
                  value={
                    data.energyKj !== null
                      ? `${data.energyKj.toFixed(1)} kJ`
                      : "Unavailable"
                  }
                  unit={data.energyKcal !== null ? `/ ${data.energyKcal} kcal` : undefined}
                />
                {data.energyReason && (
                  <div className="py-1.5 border-b border-border-subtle/50 last:border-0">
                    <span className="text-xs font-mono text-muted">
                      {data.energyReason}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
