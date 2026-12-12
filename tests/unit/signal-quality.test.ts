import { describe, it, expect } from "vitest";
import { assessPpgQuality, assessContactQuality } from "@/lib/analytics/signal-quality";
import type { PpgSample } from "@/lib/contracts/measurement";

function makeSample(green: number): PpgSample {
  return {
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    deviceId: "test",
    source: "simulator",
    green,
    red: green * 0.6,
    infrared: green * 0.8,
    sampleRateHz: 50,
  };
}

describe("assessPpgQuality", () => {
  it("returns invalid for fewer than 10 samples", () => {
    const result = assessPpgQuality([makeSample(32000)]);
    expect(result.quality).toBe("invalid");
    expect(result.score).toBe(0);
  });

  it("returns good or excellent for clean stable signal", () => {
    const samples = Array.from({ length: 50 }, (_, i) =>
      makeSample(32000 + Math.sin(i / 5) * 1000)
    );
    const result = assessPpgQuality(samples);
    expect(["excellent", "good"]).toContain(result.quality);
  });

  it("detects clipping and marks full-scale rail saturation invalid", () => {
    const samples = Array.from({ length: 50 }, () => makeSample(65535));
    const result = assessPpgQuality(samples);
    expect(result.reasons).toContain("Signal clipping detected");
    expect(result.quality).toBe("invalid");
    expect(result.score).toBe(0);
  });

  it("rejects constant flat buffers, zeros, NaN, and negative signals", () => {
    const flat = Array.from({ length: 50 }, () => makeSample(50000));
    expect(assessPpgQuality(flat).quality).toBe("invalid");
    expect(assessPpgQuality(flat).score).toBe(0);

    const zeros = Array.from({ length: 50 }, () => makeSample(0));
    expect(assessPpgQuality(zeros).quality).toBe("invalid");
    expect(assessPpgQuality(zeros).score).toBe(0);

    const withNaN = Array.from({ length: 50 }, (_, i) =>
      makeSample(i === 10 ? Number.NaN : 32000 + Math.sin(i / 5) * 1000)
    );
    expect(assessPpgQuality(withNaN).quality).toBe("invalid");
    expect(assessPpgQuality(withNaN).score).toBe(0);

    const withNeg = Array.from({ length: 50 }, (_, i) =>
      makeSample(i === 5 ? -50 : 32000 + Math.sin(i / 5) * 1000)
    );
    expect(assessPpgQuality(withNeg).quality).toBe("invalid");
    expect(assessPpgQuality(withNeg).score).toBe(0);
  });

  it("accepts MAX30102 infrared-only stream when green is 0", () => {
    const irOnly: PpgSample[] = Array.from({ length: 50 }, (_, i) => ({
      id: crypto.randomUUID(),
      timestamp: Date.now() + i * 20,
      deviceId: "AVERA-V2-1ADA",
      source: "ble",
      green: 0,
      red: 64000,
      infrared: 85000 + Math.sin(i / 4) * 1800,
      sampleRateHz: 50,
    }));
    const result = assessPpgQuality(irOnly);
    expect(result.reasons).not.toContain("Signal clipping detected");
    expect(["excellent", "good"]).toContain(result.quality);
  });

  it("detects 18-bit MAX30102 rail clipping above 258000", () => {
    const saturatedIr: PpgSample[] = Array.from({ length: 50 }, (_, i) => ({
      id: crypto.randomUUID(),
      timestamp: Date.now() + i * 20,
      deviceId: "AVERA-V2-1ADA",
      source: "ble",
      green: 0,
      red: 120000,
      infrared: 262143,
      sampleRateHz: 50,
    }));
    const result = assessPpgQuality(saturatedIr);
    expect(result.reasons).toContain("Signal clipping detected");
    expect(result.quality).toBe("invalid");
  });
});

describe("assessContactQuality", () => {
  it("returns no_contact for empty input", () => {
    expect(assessContactQuality([])).toBe("no_contact");
  });

  it("returns no_contact for non-finite or zero-G dead sensor magnitudes", () => {
    expect(assessContactQuality([Number.NaN, Number.POSITIVE_INFINITY])).toBe("no_contact");
    expect(assessContactQuality(Array(20).fill(0))).toBe("no_contact");
  });

  it("returns good for stable accelerometer", () => {
    const magnitudes = Array(20).fill(1.0);
    expect(assessContactQuality(magnitudes)).toBe("good");
  });

  it("returns poor for highly variable accelerometer", () => {
    const magnitudes = [0.1, 3.5, 0.2, 4.1, 0.1, 3.9, 0.3, 4.2, 0.1, 3.8];
    expect(assessContactQuality(magnitudes)).toBe("poor");
  });
});

