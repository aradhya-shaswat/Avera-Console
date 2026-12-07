import { describe, it, expect, beforeEach } from "vitest";
import { TelemetryFlusher } from "@/lib/persistence/telemetry-flusher";
import { aggregateDailyMetrics } from "@/lib/persistence/daily-aggregator";
import type { DeviceEvent } from "@/lib/devices/adapter";

describe("TelemetryFlusher", () => {
  let flusher: TelemetryFlusher;

  beforeEach(() => {
    flusher = new TelemetryFlusher();
  });

  it("ingests telemetry events into queues without throwing", () => {
    const hrEvent: DeviceEvent = {
      type: "heart_rate",
      data: {
        id: "11111111-1111-4111-8111-111111111111",
        timestamp: Date.now(),
        deviceId: "AVERA-TEST-01",
        source: "simulator",
        bpm: 64,
        confidence: 0.95,
        quality: "good",
      },
    };

    const piEvent: DeviceEvent = {
      type: "pulse_interval",
      data: {
        id: "22222222-2222-4222-8222-222222222222",
        timestamp: Date.now(),
        deviceId: "AVERA-TEST-01",
        source: "simulator",
        intervalMs: 937,
        rrIntervalMs: 937,
        artifactFlag: false,
      },
    };

    const tempEvent: DeviceEvent = {
      type: "skin_temperature",
      data: {
        id: "33333333-3333-4333-8333-333333333333",
        timestamp: Date.now(),
        deviceId: "AVERA-TEST-01",
        source: "simulator",
        celsius: 33.2,
        isEstimate: true,
      },
    };

    const spo2Event: DeviceEvent = {
      type: "spo2",
      data: {
        id: "44444444-4444-4444-8444-444444444444",
        timestamp: Date.now(),
        deviceId: "AVERA-TEST-01",
        source: "simulator",
        percent: 98,
        isEstimate: true,
      },
    };

    const imuEvent: DeviceEvent = {
      type: "imu_sample",
      data: {
        id: "55555555-5555-4555-8555-555555555555",
        timestamp: Date.now(),
        deviceId: "AVERA-TEST-01",
        source: "simulator",
        accelX: 0.02,
        accelY: 0.98,
        accelZ: 0.03,
        sampleRateHz: 50,
      },
    };

    expect(() => {
      flusher.ingest(hrEvent);
      flusher.ingest(piEvent);
      flusher.ingest(tempEvent);
      flusher.ingest(spo2Event);
      flusher.ingest(imuEvent);
    }).not.toThrow();
  });

  it("handles empty flush safely", async () => {
    await expect(flusher.flush()).resolves.toBeUndefined();
  });

  it("handles start and stop lifecycle cleanly", async () => {
    flusher.start("AVERA-TEST-01");
    await expect(flusher.stop()).resolves.toBeUndefined();
  });

  it("correctly downsamples IMU samples by 5:1 continuously without stalling", () => {
    for (let i = 0; i < 25; i++) {
      flusher.ingest({
        type: "imu_sample",
        data: {
          id: `imu-${i}`,
          timestamp: Date.now() + i * 20,
          deviceId: "AVERA-TEST-01",
          source: "simulator",
          accelX: 0.01,
          accelY: 0.99,
          accelZ: 0.02,
          sampleRateHz: 50,
        },
      });
    }

    // 25 samples with 5:1 downsampling (samples 0, 5, 10, 15, 20) must yield exactly 5 queued samples
    expect(flusher.getQueueLengths().imu).toBe(5);
  });
});

describe("Daily Aggregator", () => {
  it("returns null when no telemetry exists for the date", async () => {
    const summary = await aggregateDailyMetrics("NON_EXISTENT_DEV", "1999-01-01");
    expect(summary).toBeNull();
  });
});

