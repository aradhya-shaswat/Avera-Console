/**
 * Photoplethysmography (PPG) Peak Detection Pipeline.
 *
 * Designed for raw MAX30102 Infrared (880 nm) FIFO streaming at 100 Hz.
 * Replaces Pan-Tompkins (ECG-specific) with optical pulse peak extraction:
 * 1. DC offset removal
 * 2. 0.5–4.0 Hz physiological band-pass filter (30–240 bpm)
 * 3. Adaptive thresholding with dicrotic notch suppression
 * 4. 300 ms refractory period enforcement
 * 5. Inter-beat pulse interval (PPI in ms) extraction
 */

export interface PpgPeak {
  index: number;
  timestamp: number;
  amplitude: number;
  ppiMs?: number;
}

export interface PpgPipelineResult {
  peaks: PpgPeak[];
  pulseIntervalsMs: number[];
  estimatedBpm: number | null;
  filteredSignal: number[];
  signalSnr: number;
}

function isFiniteSignal(values: number[]): boolean {
  return values.every(Number.isFinite);
}

export function removeDcOffset(samples: number[], alpha: number = 0.95): number[] {
  if (samples.length === 0 || !isFiniteSignal(samples)) return [];
  const result: number[] = new Array(samples.length);
  let mean = samples[0];

  for (let i = 0; i < samples.length; i++) {
    mean = alpha * mean + (1 - alpha) * samples[i];
    result[i] = samples[i] - mean;
  }

  return result;
}

export function bandpassFilter(
  samples: number[],
  sampleRateHz: number = 100
): number[] {
  if (!Number.isFinite(sampleRateHz) || sampleRateHz <= 0 || !isFiniteSignal(samples)) {
    return [];
  }
  if (samples.length < 5) return [...samples];

  // 1. High-pass (low-cut ~0.5 Hz): subtract moving average window of ~1.5s
  const lowCutWindow = Math.max(3, Math.round(sampleRateHz * 1.5));
  const hp: number[] = new Array(samples.length);
  let runningSum = 0;

  for (let i = 0; i < samples.length; i++) {
    runningSum += samples[i];
    if (i >= lowCutWindow) {
      runningSum -= samples[i - lowCutWindow];
      hp[i] = samples[i] - runningSum / lowCutWindow;
    } else {
      hp[i] = samples[i] - runningSum / (i + 1);
    }
  }

  // 2. Low-pass (high-cut ~4.0 Hz): moving average window of ~0.12s
  const highCutWindow = Math.max(2, Math.round(sampleRateHz * 0.12));
  const lp: number[] = new Array(samples.length);
  let lpSum = 0;

  for (let i = 0; i < hp.length; i++) {
    lpSum += hp[i];
    if (i >= highCutWindow) {
      lpSum -= hp[i - highCutWindow];
      lp[i] = lpSum / highCutWindow;
    } else {
      lp[i] = lpSum / (i + 1);
    }
  }

  return lp;
}

export function detectPpgPeaks(
  filtered: number[],
  timestamps: number[],
  sampleRateHz: number = 100,
  minRefractoryMs: number = 300
): PpgPeak[] {
  if (
    filtered.length < 5 ||
    timestamps.length === 0 ||
    !Number.isFinite(sampleRateHz) ||
    sampleRateHz <= 0 ||
    !isFiniteSignal(filtered)
  ) {
    return [];
  }

  const refractorySamples = Math.round((minRefractoryMs / 1000) * sampleRateHz);
  const peaks: PpgPeak[] = [];

  const maxLocal = Math.max(...filtered);
  if (!Number.isFinite(maxLocal) || maxLocal <= 0) return [];
  let threshold = Math.max(10, maxLocal * 0.45);
  let lastPeakIndex = -refractorySamples;
  let lastPeakAmplitude = 0;
  let armed = true;

  for (let i = 1; i < filtered.length - 1; i++) {
    const prev = filtered[i - 1];
    const curr = filtered[i];
    const next = filtered[i + 1];

    if (!armed && curr <= Math.max(0, lastPeakAmplitude * 0.15)) {
      armed = true;
    }

    if (armed && curr > prev && curr >= next && curr > threshold) {
      if (i - lastPeakIndex >= refractorySamples) {
        const peakTime = timestamps[i] ?? (timestamps[0] + (i / sampleRateHz) * 1000);
        const ppiMs =
          peaks.length > 0
            ? Math.round(peakTime - peaks[peaks.length - 1].timestamp)
            : undefined;

        const isDicrotic =
          ppiMs !== undefined &&
          ppiMs <= 550 &&
          curr < lastPeakAmplitude * 0.72;

        if (!isDicrotic) {
          peaks.push({
            index: i,
            timestamp: peakTime,
            amplitude: curr,
            ppiMs,
          });

          lastPeakIndex = i;
          lastPeakAmplitude = curr;
          armed = false;
          threshold = Math.max(10, threshold * 0.7 + curr * 0.3 * 0.5);
        }
      }
    }
  }

  return peaks;
}

export function processPpgPipeline(
  rawIrSamples: number[],
  timestamps: number[],
  sampleRateHz: number = 100
): PpgPipelineResult {
  if (
    rawIrSamples.length < 10 ||
    timestamps.length < rawIrSamples.length ||
    !Number.isFinite(sampleRateHz) ||
    sampleRateHz <= 0 ||
    !isFiniteSignal(rawIrSamples) ||
    !isFiniteSignal(timestamps.slice(0, rawIrSamples.length))
  ) {
    return {
      peaks: [],
      pulseIntervalsMs: [],
      estimatedBpm: null,
      filteredSignal: [],
      signalSnr: 0,
    };
  }

  const rawMin = Math.min(...rawIrSamples);
  const rawMax = Math.max(...rawIrSamples);
  if (rawMin < 0 || rawMax <= 0 || rawMax - rawMin === 0) {
    return {
      peaks: [],
      pulseIntervalsMs: [],
      estimatedBpm: null,
      filteredSignal: rawIrSamples.map(() => 0),
      signalSnr: 0,
    };
  }

  const acSignal = removeDcOffset(rawIrSamples);

  const filtered = bandpassFilter(acSignal, sampleRateHz);

  const peaks = detectPpgPeaks(filtered, timestamps, sampleRateHz, 300);

  const pulseIntervalsMs: number[] = [];
  for (let i = 1; i < peaks.length; i++) {
    const dt = peaks[i].timestamp - peaks[i - 1].timestamp;
    if (dt >= 300 && dt <= 1800) {
      pulseIntervalsMs.push(Math.round(dt));
    }
  }

  let estimatedBpm: number | null = null;
  if (pulseIntervalsMs.length >= 2) {
    const sorted = [...pulseIntervalsMs].sort((a, b) => a - b);
    const medianPpi = sorted[Math.floor(sorted.length / 2)];
    if (medianPpi > 0) {
      estimatedBpm = Math.round(60000 / medianPpi);
    }
  }

  const absFiltered = filtered.map((v) => Math.abs(v));
  const mean = absFiltered.reduce((s, v) => s + v, 0) / (filtered.length || 1);
  const max = Math.max(...absFiltered, 0);
  const snr =
    max <= 0 || mean <= 0 || peaks.length === 0
      ? 0
      : Math.min(100, Math.round((max / mean) * 25));

  return {
    peaks,
    pulseIntervalsMs,
    estimatedBpm,
    filteredSignal: filtered,
    signalSnr: snr,
  };
}

