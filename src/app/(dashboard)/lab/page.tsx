"use client";

import { useEffect, useRef, useState } from "react";
import { useDeviceStore, useMetricsStore } from "@/store";
import { deviceManager } from "@/lib/devices/device-manager";
import { assessPpgQuality } from "@/lib/analytics/signal-quality";
import { MetricReadout } from "@/components/metrics/metric-card";
import { cn } from "@/lib/utils";
import type { ImuSample, PpgSample } from "@/lib/contracts/measurement";
import type { DeviceEvent } from "@/lib/devices/adapter";
import type { SimulatorScenario } from "@/lib/simulator/scenarios";

type LabChartMode = "ppg" | "split" | "accel";

const CHART_MODES: { value: LabChartMode; label: string }[] = [
  { value: "ppg", label: "PPG" },
  { value: "split", label: "Side-by-Side" },
  { value: "accel", label: "ADXL345" },
];

const SCENARIOS: { value: SimulatorScenario; label: string }[] = [
  { value: "resting", label: "Resting" },
  { value: "exercising", label: "Exercising" },
  { value: "sleeping", label: "Sleeping" },
  { value: "motion_artifact", label: "Motion" },
  { value: "poor_contact", label: "Contact" },
  { value: "disconnected", label: "Offline" },
];

const MAX_WAVEFORM_POINTS = 160;

function drawOscilloscopeGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
) {
  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = "rgba(143, 144, 137, 0.12)";
  ctx.lineWidth = 0.5;
  const gridSpacing = 28;
  for (let x = 0; x < width; x += gridSpacing) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = 0; y < height; y += gridSpacing) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
}

function drawStandbyLine(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  strokeStyle = "rgba(135, 151, 131, 0.35)"
) {
  ctx.beginPath();
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.moveTo(0, height / 2);
  ctx.lineTo(width, height / 2);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawWaveformTrace(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  values: number[],
  maxPoints: number,
  toY: (value: number) => number,
  strokeStyle: string,
  lineWidth: number,
  dashed = false
) {
  if (values.length < 2) return;
  ctx.beginPath();
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  if (dashed) ctx.setLineDash([4, 3]);
  values.forEach((value, i) => {
    const x = (i / (maxPoints - 1)) * width;
    const y = Math.max(2, Math.min(height - 2, toY(value)));
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  if (dashed) ctx.setLineDash([]);
}

export default function LabPage() {
  const { deviceState, deviceInfo, scenario, setScenario } = useDeviceStore();
  const liveHr = useMetricsStore((s) => s.liveHr);
  const liveSpO2 = useMetricsStore((s) => s.liveSpO2);
  const liveSkinTemp = useMetricsStore((s) => s.liveSkinTemp);
  const liveMotionStatus = useMetricsStore((s) => s.liveMotionStatus);
  const liveSteps = useMetricsStore((s) => s.liveSteps);
  const liveFingerDetected = useMetricsStore((s) => s.liveFingerDetected);
  const livePrv = useMetricsStore((s) => s.livePrv);
  const liveSignalQuality = useMetricsStore((s) => s.liveSignalQuality);

  const ppgBufferRef = useRef<PpgSample[]>([]);
  const imuBufferRef = useRef<ImuSample[]>([]);
  const sampleCounterRef = useRef<number>(0);
  const imuCounterRef = useRef<number>(0);
  const accelScaleRef = useRef<number>(2);
  const [chartMode, setChartMode] = useState<LabChartMode>("split");
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 767px)").matches : false
  );
  const effectiveChartMode: LabChartMode =
    isCompactViewport && chartMode === "split" ? "ppg" : chartMode;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(max-width: 767px)");
    const sync = () => setIsCompactViewport(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  const [signalQuality, setSignalQuality] = useState<string>("good");
  const [accelScaleG, setAccelScaleG] = useState<number>(2);
  const [latestImu, setLatestImu] = useState<{
    x: number;
    y: number;
    z: number;
    mag: number;
  } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const accelCanvasRef = useRef<HTMLCanvasElement>(null);
  const animRef = useRef<number>(0);

  const isConnected = deviceState.connectionState === "connected";
  const isHardwareConnected =
    isConnected && !deviceState.isSimulated && deviceState.transport !== "simulator";
  const activeQuality = isHardwareConnected ? liveSignalQuality : signalQuality;
  const transportLabel =
    deviceState.transport === "serial"
      ? "USB SERIAL"
      : deviceState.transport === "wifi"
      ? "WI-FI LAN"
      : "HARDWARE BLE";

  const displayedImu = isConnected ? latestImu : null;
  const displayedAccelScaleG = isConnected ? accelScaleG : 2;

  useEffect(() => {
    if (!isConnected) {
      ppgBufferRef.current = [];
      imuBufferRef.current = [];
      accelScaleRef.current = 2;
    }
  }, [isConnected]);

  useEffect(() => {
    const unsub = deviceManager.addDeviceEventListener((event: DeviceEvent) => {
      if (event.type === "ppg_sample") {
        const buf = ppgBufferRef.current;
        buf.push(event.data);
        if (buf.length > MAX_WAVEFORM_POINTS) {
          buf.shift();
        }

        sampleCounterRef.current++;
        if (sampleCounterRef.current % 50 === 0 && buf.length >= 10) {
          const assessment = assessPpgQuality(buf);
          setSignalQuality(assessment.quality);
        }
      } else if (event.type === "imu_sample") {
        const buf = imuBufferRef.current;
        buf.push(event.data);
        if (buf.length > MAX_WAVEFORM_POINTS) {
          buf.shift();
        }

        imuCounterRef.current++;
        if (imuCounterRef.current % 5 === 0 || buf.length === 1) {
          const { accelX, accelY, accelZ } = event.data;
          setLatestImu({
            x: accelX,
            y: accelY,
            z: accelZ,
            mag: Math.sqrt(accelX * accelX + accelY * accelY + accelZ * accelZ),
          });
        }
      }
    });

    return () => unsub?.();
  }, []);

  useEffect(() => {
    function draw() {
      const ppgCanvas = canvasRef.current;
      if (ppgCanvas && effectiveChartMode !== "accel") {
        const ctx = ppgCanvas.getContext("2d");
        if (ctx) {
          const { width, height } = ppgCanvas;
          drawOscilloscopeGrid(ctx, width, height);

          const ppgBuffer = ppgBufferRef.current;
          if (!isConnected || ppgBuffer.length < 2) {
            drawStandbyLine(ctx, width, height);
          } else {
            const redValues = ppgBuffer.map((s) => s.red ?? s.green ?? 0);
            const minRed = Math.min(...redValues);
            const rangeRed = Math.max(...redValues) - minRed || 1;
            drawWaveformTrace(
              ctx,
              width,
              height,
              redValues,
              MAX_WAVEFORM_POINTS,
              (val) => height - ((val - minRed) / rangeRed) * (height * 0.65) - height * 0.15,
              "rgba(201, 123, 94, 0.45)",
              1.25
            );

            const irValues = ppgBuffer.map((s) => s.infrared ?? s.green ?? s.red ?? 0);
            const minIr = Math.min(...irValues);
            const rangeIr = Math.max(...irValues) - minIr || 1;
            drawWaveformTrace(
              ctx,
              width,
              height,
              irValues,
              MAX_WAVEFORM_POINTS,
              (val) => height - ((val - minIr) / rangeIr) * (height * 0.65) - height * 0.15,
              "#879783",
              2
            );
          }
        }
      }

      const accelCanvas = accelCanvasRef.current;
      if (accelCanvas && effectiveChartMode !== "ppg") {
        const ctx = accelCanvas.getContext("2d");
        if (ctx) {
          const { width, height } = accelCanvas;
          drawOscilloscopeGrid(ctx, width, height);

          const imuBuffer = imuBufferRef.current;
          if (!isConnected || imuBuffer.length < 2) {
            drawStandbyLine(ctx, width, height, "rgba(199, 173, 121, 0.35)");
          } else {
            const xVals = imuBuffer.map((s) => s.accelX);
            const yVals = imuBuffer.map((s) => s.accelY);
            const zVals = imuBuffer.map((s) => s.accelZ);
            const magVals = imuBuffer.map((s) =>
              Math.sqrt(s.accelX * s.accelX + s.accelY * s.accelY + s.accelZ * s.accelZ)
            );

            let peakG = 0;
            for (let i = 0; i < imuBuffer.length; i++) {
              peakG = Math.max(
                peakG,
                Math.abs(xVals[i]),
                Math.abs(yVals[i]),
                Math.abs(zVals[i]),
                magVals[i]
              );
            }
            const nextScaleG = Math.max(2, Math.ceil(peakG * 2) / 2);
            if (nextScaleG !== accelScaleRef.current) {
              accelScaleRef.current = nextScaleG;
              setAccelScaleG(nextScaleG);
            }

            drawStandbyLine(ctx, width, height, "rgba(143, 144, 137, 0.3)");

            const toAccelY = (val: number) =>
              height / 2 - (val / nextScaleG) * (height * 0.42);

            drawWaveformTrace(
              ctx,
              width,
              height,
              magVals,
              MAX_WAVEFORM_POINTS,
              toAccelY,
              "rgba(155, 135, 163, 0.85)",
              1.5,
              true
            );
            drawWaveformTrace(
              ctx,
              width,
              height,
              xVals,
              MAX_WAVEFORM_POINTS,
              toAccelY,
              "#C7AD79",
              1.75
            );
            drawWaveformTrace(
              ctx,
              width,
              height,
              yVals,
              MAX_WAVEFORM_POINTS,
              toAccelY,
              "#7A9BB5",
              1.75
            );
            drawWaveformTrace(
              ctx,
              width,
              height,
              zVals,
              MAX_WAVEFORM_POINTS,
              toAccelY,
              "#879783",
              1.75
            );
          }
        }
      }

      animRef.current = requestAnimationFrame(draw);
    }

    animRef.current = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(animRef.current);
  }, [isConnected, effectiveChartMode]);

  async function handleScenarioChange(s: SimulatorScenario) {
    setScenario(s);

    let adapter = deviceManager.getAdapter();
    if (!adapter || !("setScenario" in adapter)) {
      deviceManager.useSimulator();
      adapter = deviceManager.getAdapter();
    }

    if (adapter && "setScenario" in adapter) {
      (adapter as { setScenario: (s: SimulatorScenario) => void }).setScenario(s);
    }

    if (deviceManager.getState().connectionState !== "connected") {
      await deviceManager.connect();
      await deviceManager.startStreaming();
    }
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto md:overflow-hidden select-none pb-24 md:pb-0">
      <div className="hidden md:flex h-16 px-6 md:px-8 border-b border-border-subtle shrink-0 items-center justify-between gap-3">
        <h1 className="text-3xl md:text-4xl font-display font-normal tracking-tight text-foreground">
          AVERA Lab
        </h1>

        {isHardwareConnected ? (
          <div className="flex items-center gap-2 py-1">
            {liveFingerDetected !== null && (
              <span
                className={cn(
                  "text-[11px] font-mono uppercase tracking-wider px-2.5 py-1 rounded border whitespace-nowrap",
                  liveFingerDetected
                    ? "border-quality-good/40 text-quality-good"
                    : "border-border-subtle text-muted"
                )}
              >
                {liveFingerDetected ? "Optical Contact" : "No Contact"}
              </span>
            )}
            <span className="text-[11px] font-mono uppercase tracking-wider px-2.5 py-1 rounded bg-foreground text-background font-medium whitespace-nowrap">
              {deviceInfo?.name ?? deviceState.deviceId} · {transportLabel}
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-1">
            {SCENARIOS.map((s) => (
              <button
                key={s.value}
                onClick={() => handleScenarioChange(s.value)}
                className={cn(
                  "text-[11px] font-mono uppercase tracking-wider px-2.5 py-1 rounded transition-colors whitespace-nowrap",
                  scenario === s.value
                    ? "bg-foreground text-background font-medium"
                    : "text-muted hover:text-foreground border border-border-subtle"
                )}
              >
                {s.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {isHardwareConnected ? (
        <div className="md:hidden flex items-center justify-between gap-2 flex-wrap px-3 py-2 border-b border-border-subtle bg-surface-raised/20 shrink-0">
          <span className="text-[10px] font-mono uppercase tracking-wider px-2 py-1 rounded bg-foreground text-background font-medium truncate">
            {deviceInfo?.name ?? deviceState.deviceId} · {transportLabel}
          </span>
          {liveFingerDetected !== null && (
            <span
              className={cn(
                "text-[10px] font-mono uppercase tracking-wider px-2 py-1 rounded border shrink-0 whitespace-nowrap",
                liveFingerDetected
                  ? "border-quality-good/40 text-quality-good"
                  : "border-border-subtle text-muted"
              )}
            >
              {liveFingerDetected ? "Optical Contact" : "No Contact"}
            </span>
          )}
        </div>
      ) : (
        <div className="md:hidden grid grid-cols-3 sm:grid-cols-6 auto-rows-[32px] gap-1.5 p-2.5 border-b border-border-subtle bg-surface-raised/20 shrink-0">
          {SCENARIOS.map((s) => (
            <button
              key={s.value}
              onClick={() => handleScenarioChange(s.value)}
              className={cn(
                "h-8 text-[10px] font-mono uppercase tracking-wider px-1 rounded transition-colors text-center truncate flex items-center justify-center",
                scenario === s.value
                  ? "bg-foreground text-background font-medium"
                  : "text-muted hover:text-foreground border border-border-subtle bg-surface"
              )}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-col md:flex-1 md:min-h-0">
        <div className="px-4 md:px-6 py-2.5 border-b border-border-subtle flex items-center justify-between gap-2 shrink-0 flex-wrap bg-surface-raised/10">
          <span className="text-[11px] font-mono uppercase tracking-[0.14em] text-muted">
            Oscilloscope View
          </span>

          <div
            role="group"
            aria-label="Waveform view mode"
            className="inline-flex items-center gap-1"
          >
            {CHART_MODES.map((m) => (
              <button
                key={m.value}
                type="button"
                onClick={() => setChartMode(m.value)}
                className={cn(
                  "text-[11px] font-mono uppercase tracking-wider px-2.5 py-1 rounded transition-colors whitespace-nowrap",
                  m.value === "split" ? "hidden md:inline-flex" : "inline-flex",
                  effectiveChartMode === m.value
                    ? "bg-foreground text-background font-medium"
                    : "text-muted hover:text-foreground border border-border-subtle bg-surface"
                )}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div
          className={cn(
            "shrink-0 md:flex-1 md:min-h-0 border-b border-border-subtle grid divide-y md:divide-y-0 divide-border-subtle overflow-hidden",
            effectiveChartMode === "split" ? "grid-cols-1 md:grid-cols-2 md:divide-x" : "grid-cols-1"
          )}
        >
          {effectiveChartMode !== "accel" && (
            <div className="p-4 md:p-6 flex flex-col justify-between min-w-0 md:min-h-0">
              <div className="flex items-center justify-between mb-3 text-xs font-mono shrink-0 flex-wrap gap-2">
                <div className="flex items-center gap-3">
                  <span className="flex items-center gap-1.5 text-foreground font-medium uppercase tracking-[0.12em] text-[11px]">
                    <span className="w-2.5 h-0.5 bg-[#879783] inline-block" />
                    IR (880 nm)
                  </span>
                  <span className="flex items-center gap-1.5 text-muted uppercase tracking-[0.12em] text-[11px]">
                    <span className="w-2.5 h-0.5 bg-[rgba(201,123,94,0.6)] inline-block" />
                    Red (660 nm)
                  </span>
                  <span className="text-muted hidden sm:inline text-[11px]">· MAX30102 FIFO</span>
                </div>

                <span className="capitalize font-medium text-foreground text-[11px]">
                  QUALITY: {activeQuality}
                </span>
              </div>

              <div className="relative w-full h-[210px] sm:h-[240px] md:h-auto md:flex-1 border border-border-subtle overflow-hidden bg-surface-raised/20 md:min-h-[180px]">
                <canvas
                  ref={canvasRef}
                  width={effectiveChartMode === "split" ? 720 : 1400}
                  height={effectiveChartMode === "split" ? 300 : 260}
                  className="w-full h-full block"
                />
                {!isConnected && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none bg-background/50 backdrop-blur-[1px] p-4 text-center">
                    <span className="text-xs font-mono uppercase tracking-widest text-muted border border-border-subtle px-3 py-1.5 rounded bg-background">
                      Standby · Tap any scenario above to stream
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {effectiveChartMode !== "ppg" && (
            <div className="p-4 md:p-6 flex flex-col justify-between min-w-0 md:min-h-0">
              <div className="flex items-center justify-between mb-3 text-xs font-mono shrink-0 flex-wrap gap-2">
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="flex items-center gap-1.5 text-foreground font-medium uppercase tracking-[0.12em] text-[11px]">
                    <span className="w-2.5 h-0.5 bg-[#C7AD79] inline-block" />
                    X
                  </span>
                  <span className="flex items-center gap-1.5 text-foreground font-medium uppercase tracking-[0.12em] text-[11px]">
                    <span className="w-2.5 h-0.5 bg-[#7A9BB5] inline-block" />
                    Y
                  </span>
                  <span className="flex items-center gap-1.5 text-foreground font-medium uppercase tracking-[0.12em] text-[11px]">
                    <span className="w-2.5 h-0.5 bg-[#879783] inline-block" />
                    Z
                  </span>
                  <span className="flex items-center gap-1.5 text-muted uppercase tracking-[0.12em] text-[11px]">
                    <span className="w-2.5 border-t border-dashed border-[#9B87A3] inline-block" />
                    |a| Mag
                  </span>
                  <span className="text-muted hidden sm:inline text-[11px]">
                    · ADXL345 (±{displayedAccelScaleG.toFixed(1)}g)
                  </span>
                </div>

                <span className="font-medium text-foreground text-[11px] tabular-nums">
                  {displayedImu
                    ? `${displayedImu.x.toFixed(2)}, ${displayedImu.y.toFixed(2)}, ${displayedImu.z.toFixed(2)} g · |a| ${displayedImu.mag.toFixed(2)}g`
                    : `${liveMotionStatus} · ${liveSteps} steps`}
                </span>
              </div>

              <div className="relative w-full h-[210px] sm:h-[240px] md:h-auto md:flex-1 border border-border-subtle overflow-hidden bg-surface-raised/20 md:min-h-[180px]">
                <canvas
                  ref={accelCanvasRef}
                  width={effectiveChartMode === "split" ? 720 : 1400}
                  height={effectiveChartMode === "split" ? 300 : 260}
                  className="w-full h-full block"
                />
                <div className="absolute inset-y-1.5 right-2 flex flex-col justify-between items-end pointer-events-none text-[10px] font-mono text-muted/70 tabular-nums">
                  <span>+{displayedAccelScaleG.toFixed(1)}g</span>
                  <span>0g</span>
                  <span>-{displayedAccelScaleG.toFixed(1)}g</span>
                </div>
                {!isConnected && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none bg-background/50 backdrop-blur-[1px] p-4 text-center">
                    <span className="text-xs font-mono uppercase tracking-widest text-muted border border-border-subtle px-3 py-1.5 rounded bg-background">
                      Standby · Tap any scenario above to stream
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-x divide-y lg:divide-y-0 divide-border-subtle shrink-0">
          <MetricReadout
            label="Pulse"
            value={liveHr ?? "—"}
            unit="bpm"
            quality="good"
            size="md"
          />
          <MetricReadout
            label="SpO₂"
            value={liveSpO2 ? `${liveSpO2}%` : "—"}
            quality="good"
            isEstimate
            size="md"
          />
          <MetricReadout
            label="Skin Temp"
            value={liveSkinTemp ? `${liveSkinTemp.toFixed(1)}°C` : "—"}
            trend="neutral"
            trendValue="TMP117 (not core)"
            quality="good"
            isEstimate
            size="md"
          />
          <MetricReadout
            label="PRV (RMSSD)"
            value={livePrv ? `${livePrv} ms` : "—"}
            isEstimate
            quality="good"
            size="md"
          />
          <MetricReadout
            label="Motion"
            value={liveMotionStatus ?? "—"}
            trend="neutral"
            trendValue={liveSteps !== null ? `ADXL345 · ${liveSteps} steps` : "ADXL345 awaiting"}
            size="md"
          />
          <MetricReadout
            label="Signal State"
            value={activeQuality}
            quality={
              activeQuality === "excellent" || activeQuality === "good"
                ? "good"
                : "fair"
            }
            size="md"
            className="capitalize"
          />
        </div>
      </div>
    </div>
  );
}
