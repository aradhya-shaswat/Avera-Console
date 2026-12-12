import type { PpgSample } from "@/lib/contracts/measurement";

export type QualityAssessment = {
  quality: "excellent" | "good" | "fair" | "poor" | "invalid";
  score: number;
  reasons: string[];
};

const SATURATED_16BIT_RAIL = 65530;
const SATURATED_18BIT_RAIL = 258000;

function hasPlateauClipping(
  values: number[],
  max: number,
  saturatedRail: number = SATURATED_16BIT_RAIL
): boolean {
  if (max <= 0 || values.length === 0) return false;

  const saturatedCount = values.filter((v) => v >= saturatedRail).length;
  if (saturatedCount / values.length > 0.05) {
    return true;
  }

  const ceilingTol = Math.max(1e-6, max * 1e-5);
  let run = 0;
  let maxPlateauSamples = 0;
  for (const v of values) {
    if (v >= max - ceilingTol) {
      run++;
    } else {
      if (run >= 2) maxPlateauSamples += run;
      run = 0;
    }
  }
  if (run >= 2) maxPlateauSamples += run;

  return maxPlateauSamples >= 3 && maxPlateauSamples / values.length > 0.05;
}

export function assessPpgQuality(samples: PpgSample[]): QualityAssessment {
  if (samples.length < 10) {
    return {
      quality: "invalid",
      score: 0,
      reasons: ["Insufficient samples"],
    };
  }

  const signalValues: number[] = [];
  for (const s of samples) {
    if (
      (s.green !== undefined && (!Number.isFinite(s.green) || s.green < 0)) ||
      (s.red !== undefined && (!Number.isFinite(s.red) || s.red < 0)) ||
      (s.infrared !== undefined && (!Number.isFinite(s.infrared) || s.infrared < 0))
    ) {
      return {
        quality: "invalid",
        score: 0,
        reasons: ["Non-finite or negative optical signal"],
      };
    }

    // MAX30102 infrared & red channels; fallback to green
    const value = s.green > 0 ? s.green : (s.infrared ?? s.red ?? 0);
    if (!Number.isFinite(value) || value < 0) {
      return {
        quality: "invalid",
        score: 0,
        reasons: ["Non-finite or negative optical signal"],
      };
    }
    signalValues.push(value);
  }

  const min = Math.min(...signalValues);
  const max = Math.max(...signalValues);
  const range = max - min;
  const mean = signalValues.reduce((s, v) => s + v, 0) / signalValues.length;

  if (max <= 0) {
    return {
      quality: "invalid",
      score: 0,
      reasons: ["Zero-filled or absent optical signal"],
    };
  }

  const hasGreenChannel = samples.some((s) => s.green > 0);
  const clipping = hasPlateauClipping(
    signalValues,
    max,
    hasGreenChannel ? SATURATED_16BIT_RAIL : SATURATED_18BIT_RAIL
  );

  if (range === 0 || (mean > 10 && range / mean < 1e-4)) {
    const reasons = clipping
      ? ["Signal clipping detected", "Flat or constant optical signal"]
      : ["Flat or constant optical signal"];
    return {
      quality: "invalid",
      score: 0,
      reasons,
    };
  }

  const snr = computeSnr(signalValues);
  const { maxJumpRatio, meanStepRatio } = assessMotionArtifact(signalValues);

  const reasons: string[] = [];
  let score = 100;

  if (snr < 10) {
    score -= 40;
    reasons.push("Low SNR");
  } else if (snr < 20) {
    score -= 20;
    reasons.push("Moderate SNR");
  }

  if (clipping) {
    score -= 40;
    reasons.push("Signal clipping detected");
  }

  if (maxJumpRatio > 0.3 || meanStepRatio > 0.25) {
    score -= 30;
    reasons.push("Motion artifact detected");
  }

  if (meanStepRatio > 0.35) {
    score -= 30;
    reasons.push("Excessive signal noise");
  }

  score = Math.max(0, Math.min(100, score));

  let quality: QualityAssessment["quality"];
  if (score >= 80) quality = "excellent";
  else if (score >= 60) quality = "good";
  else if (score >= 40) quality = "fair";
  else if (score >= 20) quality = "poor";
  else quality = "invalid";

  return { quality, score, reasons };
}

function computeSnr(values: number[]): number {
  if (values.length < 4) return 0;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const variance =
    values.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / values.length;
  const noise = Math.sqrt(variance);
  if (!Number.isFinite(noise) || noise <= 0) return 0;
  return mean / noise;
}

function assessMotionArtifact(values: number[]): { maxJumpRatio: number; meanStepRatio: number } {
  if (values.length < 3) return { maxJumpRatio: 0, meanStepRatio: 0 };
  const diffs = values.slice(1).map((v, i) => Math.abs(v - values[i]));
  const maxDiff = Math.max(...diffs);
  const meanDiff = diffs.reduce((s, v) => s + v, 0) / diffs.length;
  const range = Math.max(...values) - Math.min(...values);
  if (range <= 0) return { maxJumpRatio: 0, meanStepRatio: 0 };
  return {
    maxJumpRatio: maxDiff / range,
    meanStepRatio: meanDiff / range,
  };
}

export function assessContactQuality(
  accelMagnitudes: number[]
): "good" | "poor" | "no_contact" {
  if (accelMagnitudes.length === 0) return "no_contact";
  const valid = accelMagnitudes.filter((v) => Number.isFinite(v) && v >= 0);
  if (valid.length === 0 || valid.length < accelMagnitudes.length * 0.5) {
    return "no_contact";
  }
  const mean = valid.reduce((s, v) => s + v, 0) / valid.length;
  if (mean < 0.2 || mean > 8) return "no_contact";
  const variance =
    valid.reduce((s, v) => s + Math.pow(v - 1, 2), 0) / valid.length;
  if (variance > 2) return "poor";
  return "good";
}

