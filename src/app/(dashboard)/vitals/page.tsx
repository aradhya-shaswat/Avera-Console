"use client";

import { MetricReadout } from "@/components/metrics/metric-card";
import { HrTrendChart } from "@/components/charts/hr-trend-chart";
import { SimBadge } from "@/components/shared/badges";
import { useVitalsData } from "@/lib/hooks/useVitalsData";
import { formatBpm, formatPercent, formatRelativeTime } from "@/lib/utils";
import type { ProvenanceStatus } from "@/lib/contracts/provenance";

function formatMetricByProvenance(
  status: ProvenanceStatus,
  formattedValue: string
): string {
  if (status === "live_hardware" || status === "simulated" || status === "derived") {
    return formattedValue;
  }
  if (status === "invalid") return "Invalid";
  if (status === "stale") return "Stale";
  return "—";
}

export default function VitalsPage() {
  const { data } = useVitalsData();

  const hrProv = data.provenance.hr;
  const spO2Prov = data.provenance.spO2;
  const skinProv = data.provenance.skinTemp;
  const prvProv = data.provenance.prv;
  const motionProv = data.provenance.motion;
  const histTempProv = data.provenance.historicalSkinTemp;

  const badgeText = !data.isStreaming
    ? "Disconnected"
    : data.isSimulatorActive
    ? "Simulated Stream"
    : "Live Telemetry";

  const statusNarrative = (() => {
    if (!data.isStreaming) {
      return data.hasHistoricalData
        ? `Device disconnected. Historical 12h records shown below are separate from live readings.${
            histTempProv.isValid && histTempProv.value !== null && histTempProv.timestamp
              ? ` Last persisted skin temp: ${histTempProv.value.toFixed(1)}°C (${formatRelativeTime(histTempProv.timestamp)}).`
              : ""
          }`
        : "No device connected. Connect wearable hardware in Devices to stream live optical pulse, SpO₂, skin temperature, and motion telemetry.";
    }
    if (hrProv.status === "invalid" || data.fingerDetected === false) {
      return "Optical sensor reports no steady finger/skin contact. Live HR and SpO₂ are marked invalid without substituting historical values.";
    }
    if (hrProv.status === "stale") {
      return "Live heart-rate packets exceeded the freshness window and are marked stale.";
    }
    if (hrProv.isValid && data.currentBpm !== null) {
      return `${
        data.isSimulatorActive ? "Simulated stream" : "Live hardware stream"
      } at ${data.currentBpm} bpm with ${data.rawSignalQuality} optical signal quality.`;
    }
    return "Device connected and streaming; waiting for initial optical sensor frames.";
  })();

  return (
    <div className="flex flex-col h-full overflow-y-auto md:overflow-hidden select-none pb-20 md:pb-0">
      <div className="hidden md:flex h-16 px-6 md:px-8 border-b border-border-subtle shrink-0 items-center justify-between">
        <div className="flex items-center gap-3">
          <h1 className="text-3xl md:text-4xl font-display font-normal tracking-tight text-foreground">
            Vitals & Biometrics
          </h1>
          {data.isSimulatorActive && <SimBadge />}
        </div>

        <div className="flex items-center gap-3">
          {data.isStreaming ? (
            <span className="text-xs font-mono tracking-widest uppercase px-2.5 py-1 rounded border border-quality-good/40 text-quality-good flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-quality-good animate-pulse shrink-0" />
              {badgeText}
            </span>
          ) : (
            <span className="text-xs font-mono tracking-widest uppercase px-2.5 py-1 rounded border border-border-subtle text-muted">
              {badgeText}
            </span>
          )}
        </div>
      </div>

      <div className="flex-1 flex flex-col md:grid md:grid-rows-2 min-h-0">
        <div className="golden-ratio-grid border-b border-border-subtle md:overflow-hidden md:h-full">
          <div className="p-5 md:p-8 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-border-subtle">
            <div>
              <div className="flex items-center justify-between mb-4">
                <span className="text-xs font-mono uppercase tracking-[0.2em] text-muted font-medium">
                  Live Heart Rate
                </span>
                <span className="text-xs font-mono tracking-widest uppercase px-2.5 py-0.5 rounded border border-border-subtle text-muted">
                  {hrProv.status === "invalid"
                    ? "No Contact"
                    : hrProv.status === "stale"
                    ? "Stale"
                    : hrProv.isValid && data.currentBpm !== null
                    ? data.isSimulatorActive
                      ? "Simulated"
                      : data.currentBpm > 100
                      ? "Elevated"
                      : "Live"
                    : "Standby"}
                </span>
              </div>

              <div className="flex items-baseline gap-3 my-2">
                <span className="text-6xl sm:text-7xl md:text-8xl lg:text-9xl font-display font-normal tracking-tighter text-foreground leading-none">
                  {hrProv.isValid ? formatBpm(data.currentBpm) : formatMetricByProvenance(hrProv.status, "—")}
                </span>
                {hrProv.isValid && (
                  <span className="text-xl font-mono text-muted">bpm</span>
                )}
              </div>

              <div className="text-xs sm:text-sm font-mono text-muted mt-2">
                HISTORICAL RESTING:{" "}
                <span className="text-foreground font-semibold font-numeric">
                  {data.restingBpm !== null ? `${data.restingBpm} bpm` : "—"}
                </span>{" "}
                · Signal Quality{" "}
                {data.isStreaming
                  ? `${data.rawSignalQuality.toUpperCase()}${
                      data.hrConfidence !== null
                        ? ` (${Math.round(data.hrConfidence * 100)}%)`
                        : ""
                    }`
                  : "—"}
              </div>
            </div>

            <div className="pt-4 border-t border-border-subtle/80 mt-4 md:mt-0 hidden sm:block">
              <p className="text-xs sm:text-sm text-foreground/85 leading-relaxed font-sans">
                {statusNarrative}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 divide-x divide-y divide-border-subtle md:h-full md:overflow-hidden">
            <MetricReadout
              label="Live PRV (RMSSD)"
              value={
                prvProv.isValid && data.prvRmssd !== null
                  ? data.prvRmssd
                  : formatMetricByProvenance(prvProv.status, "—")
              }
              unit={prvProv.isValid ? "ms" : undefined}
              trend="neutral"
              trendValue={
                prvProv.isValid && prvProv.timestamp
                  ? `From recent intervals · ${formatRelativeTime(prvProv.timestamp)}`
                  : data.historicalPrvRmssd !== null
                  ? `Historical: ${data.historicalPrvRmssd} ms`
                  : prvProv.reason ?? "Unavailable"
              }
              provenanceStatus={prvProv.status}
              isEstimate
              size="md"
            />
            <MetricReadout
              label="Blood Oxygen (SpO₂)"
              value={
                spO2Prov.isValid && data.spO2 !== null
                  ? formatPercent(data.spO2, 1)
                  : formatMetricByProvenance(spO2Prov.status, "—")
              }
              unit={spO2Prov.isValid ? "%" : undefined}
              trend="neutral"
              trendValue={
                spO2Prov.isValid
                  ? "Upper-arm PPG estimate"
                  : spO2Prov.reason ?? "Unavailable"
              }
              provenanceStatus={spO2Prov.status}
              isEstimate
              size="md"
            />
            <MetricReadout
              label="Skin / Contact Temp"
              value={
                skinProv.isValid && data.skinTempCelsius !== null
                  ? data.skinTempCelsius.toFixed(1)
                  : formatMetricByProvenance(skinProv.status, "—")
              }
              unit={skinProv.isValid ? "°C" : undefined}
              trend="neutral"
              trendValue={
                skinProv.isValid
                  ? "Live TMP117 contact temp (not core)"
                  : histTempProv.isValid && histTempProv.value !== null
                  ? `Historical: ${histTempProv.value.toFixed(1)}°C`
                  : "TMP117 sensor/skin-contact"
              }
              provenanceStatus={skinProv.status}
              size="md"
            />
            <MetricReadout
              label="Motion Status"
              value={
                motionProv.isValid && data.motionStatus !== null
                  ? data.motionStatus
                  : formatMetricByProvenance(motionProv.status, "—")
              }
              trend="neutral"
              trendValue={
                motionProv.isValid
                  ? data.steps !== null
                    ? `ADXL345 · ${data.steps} steps`
                    : "ADXL345 live"
                  : "Unavailable"
              }
              provenanceStatus={motionProv.status}
              size="md"
            />
          </div>
        </div>

        <div className="p-5 md:p-8 flex flex-col justify-between md:overflow-hidden md:h-full min-h-[280px] md:min-h-0">
          <div className="flex items-center justify-between mb-3 shrink-0">
            <span className="text-xs font-mono uppercase tracking-[0.2em] text-muted font-medium">
              Historical Pulse History · Last 12h
              {data.activeDeviceId ? ` (${data.activeDeviceId})` : ""}
            </span>
            <span className="text-xs font-mono text-muted text-[11px] sm:text-xs">
              {data.hrStats
                ? `MIN ${data.hrStats.min} · PEAK ${data.hrStats.max} BPM`
                : "NO RECORDS"}
            </span>
          </div>
          <div className="flex-1 w-full min-h-[220px] md:min-h-0">
            <HrTrendChart
              data={data.hrHistory}
              isSimulated={data.isSimulatorActive}
              height="100%"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
