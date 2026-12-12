import { describe, it, expect } from "vitest";
import {
  removeDcOffset,
  bandpassFilter,
  detectPpgPeaks,
  processPpgPipeline,
} from "@/lib/analytics/peak-detection";

describe("PPG Peak Detection Pipeline", () => {
  it("removes DC offset from raw high-amplitude DC baseline", () => {
    // MAX30102 typical baseline ~85000 with ~2000 AC swing
    const raw = Array.from({ length: 100 }, (_, i) => 85000 + Math.sin(i / 5) * 2000);
    const ac = removeDcOffset(raw);

    expect(ac.length).toBe(100);
    const converged = ac.slice(30);
    const mean = converged.reduce((s, v) => s + v, 0) / converged.length;
    expect(Math.abs(mean)).toBeLessThan(1000);
  });

  it("handles empty input gracefully in all stages", () => {
    expect(removeDcOffset([])).toEqual([]);
    expect(bandpassFilter([])).toEqual([]);
    expect(detectPpgPeaks([], [])).toEqual([]);

    const result = processPpgPipeline([], []);
    expect(result.peaks).toEqual([]);
    expect(result.pulseIntervalsMs).toEqual([]);
    expect(result.estimatedBpm).toBeNull();
  });

  it("enforces 300 ms refractory period between consecutive peaks", () => {
    const sampleRate = 100;
    const timestamps = Array.from({ length: 300 }, (_, i) => i * 10);

    // Create artificial pulses too close together (every 15 samples = 150 ms)
    const filtered = Array.from({ length: 300 }, (_, i) => {
      const mod = i % 15;
      return mod === 0 ? 100 : mod === 1 ? 50 : 0;
    });

    const peaks = detectPpgPeaks(filtered, timestamps, sampleRate, 300);

    // With 300 ms blanking, intervals between detected peaks must be >= 300 ms (>= 30 samples)
    for (let i = 1; i < peaks.length; i++) {
      const dt = peaks[i].timestamp - peaks[i - 1].timestamp;
      expect(dt).toBeGreaterThanOrEqual(300);
    }
  });

  it("extracts ~60 bpm heart rate from 1 Hz synthetic cardiac pulse train", () => {
    const sampleRate = 100;
    const durationSec = 6;
    const totalSamples = sampleRate * durationSec;
    const baseTime = Date.now();

    const timestamps = Array.from({ length: totalSamples }, (_, i) => baseTime + i * 10);

    // 1 Hz cardiac cycle (60 bpm) with dicrotic notch
    const rawIr = Array.from({ length: totalSamples }, (_, i) => {
      const tSec = i / sampleRate;
      const phase = tSec * 2 * Math.PI;
      const cardiacWave = Math.sin(phase) + 0.3 * Math.sin(2 * phase + 0.5);
      return 85000 + cardiacWave * 1800;
    });

    const result = processPpgPipeline(rawIr, timestamps, sampleRate);

    expect(result.peaks.length).toBeGreaterThanOrEqual(4);
    expect(result.estimatedBpm).toBeGreaterThanOrEqual(58);
    expect(result.estimatedBpm).toBeLessThanOrEqual(62);

    for (const ppi of result.pulseIntervalsMs) {
      expect(ppi).toBeGreaterThanOrEqual(950);
      expect(ppi).toBeLessThanOrEqual(1050);
    }
  });

  it("does not double-count a prominent dicrotic notch at resting HR (~60 bpm)", () => {
    const sampleRate = 50;
    const totalSamples = sampleRate * 8;
    const baseTime = Date.now();
    const timestamps = Array.from({ length: totalSamples }, (_, i) => baseTime + i * 20);

    // 60 bpm (1 Hz) with a pronounced dicrotic peak ~380 ms after systole (~55% amplitude)
    const rawIr = Array.from({ length: totalSamples }, (_, i) => {
      const cyclePos = (i % sampleRate) / sampleRate; // 0..1 s
      const systolic = Math.exp(-Math.pow((cyclePos - 0.20) / 0.06, 2));
      const dicrotic = 0.55 * Math.exp(-Math.pow((cyclePos - 0.58) / 0.07, 2));
      return 85000 + (systolic + dicrotic) * 2000;
    });

    const result = processPpgPipeline(rawIr, timestamps, sampleRate);
    expect(result.estimatedBpm).toBeGreaterThanOrEqual(57);
    expect(result.estimatedBpm).toBeLessThanOrEqual(63);
  });

  it("extracts ~120 bpm pulse rate from 2 Hz synthetic exercise pulse train", () => {
    const sampleRate = 100;
    const totalSamples = 500;
    const baseTime = Date.now();

    const timestamps = Array.from({ length: totalSamples }, (_, i) => baseTime + i * 10);

    const rawIr = Array.from({ length: totalSamples }, (_, i) => {
      const tSec = i / sampleRate;
      const phase = tSec * 2 * Math.PI * 2;
      return 85000 + Math.sin(phase) * 2500;
    });

    const result = processPpgPipeline(rawIr, timestamps, sampleRate);

    expect(result.peaks.length).toBeGreaterThanOrEqual(7);
    expect(result.estimatedBpm).toBeGreaterThanOrEqual(115);
    expect(result.estimatedBpm).toBeLessThanOrEqual(125);
  });

  it("returns null BPM and zero SNR for flat, zero-filled, or NaN signals", () => {
    const baseTime = Date.now();
    const timestamps = Array.from({ length: 100 }, (_, i) => baseTime + i * 10);

    const flatResult = processPpgPipeline(Array(100).fill(85000), timestamps, 100);
    expect(flatResult.peaks).toEqual([]);
    expect(flatResult.estimatedBpm).toBeNull();
    expect(flatResult.signalSnr).toBe(0);

    const zeroResult = processPpgPipeline(Array(100).fill(0), timestamps, 100);
    expect(zeroResult.peaks).toEqual([]);
    expect(zeroResult.estimatedBpm).toBeNull();
    expect(zeroResult.signalSnr).toBe(0);

    const nanSignal = Array.from({ length: 100 }, (_, i) => (i === 20 ? Number.NaN : 85000));
    const nanResult = processPpgPipeline(nanSignal, timestamps, 100);
    expect(nanResult.peaks).toEqual([]);
    expect(nanResult.estimatedBpm).toBeNull();
    expect(nanResult.signalSnr).toBe(0);
  });
});

