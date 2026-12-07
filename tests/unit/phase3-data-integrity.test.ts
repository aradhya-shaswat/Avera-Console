import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resolveLiveMetric,
  resolveHistoricalMetric,
} from "@/lib/contracts/provenance";
import {
  deriveVitalsData,
  type DeriveVitalsInput,
} from "@/lib/hooks/useVitalsData";
import {
  deriveRecoveryData,
  emptyRecoveryData,
} from "@/lib/hooks/useRecoveryData";
import { deriveSleepData, emptySleepData } from "@/lib/hooks/useSleepData";
import {
  deriveActivityData,
  emptyActivityData,
} from "@/lib/hooks/useActivityData";
import {
  buildJsonExportArchive,
  buildCsvExportString,
  generateTelemetryJsonExport,
  generateTelemetryCsvExport,
  type TelemetryDatasets,
} from "@/lib/export/telemetry-export";
import { useMetricsStore, useDeviceStore } from "@/store";
import { deviceManager } from "@/lib/devices/device-manager";
import type {
  HeartRateRecord,
  SkinTemperatureRecord,
  ImuSample,
  DailySummary,
} from "@/lib/contracts/measurement";
import type { SleepSession } from "@/lib/contracts/sleep";
import type { ActivitySession } from "@/lib/contracts/activity";

function emptyDatasets(): TelemetryDatasets {
  return {
    heartRate: [],
    pulseIntervals: [],
    skinTemperature: [],
    ambientTemperature: [],
    spO2: [],
    imuSamples: [],
    dailySummaries: [],
    sleepSessions: [],
    activitySessions: [],
  };
}

function baseLiveMetrics(): DeriveVitalsInput["liveMetrics"] {
  return {
    liveDeviceId: null,
    liveSource: null,
    liveHr: null,
    liveHrAt: null,
    liveHrSource: null,
    liveHrConfidence: null,
    liveSpO2: null,
    liveSpO2At: null,
    liveSpO2Source: null,
    liveSkinTemp: null,
    liveSkinTempAt: null,
    liveSkinTempSource: null,
    liveMotionStatus: null,
    liveMotionAt: null,
    liveSteps: null,
    liveFingerDetected: null,
    liveSignalQuality: "invalid",
    livePrv: null,
    livePrvAt: null,
    livePrvSource: null,
    recentHeartRate: [],
  };
}

describe("P0 Phase 3: Provenance, Honest Analytics, Source Isolation, and Exports", () => {
  beforeEach(() => {
    useMetricsStore.getState().clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. Missing Data Handling", () => {
    it("returns unavailable/null metrics with zero fabricated defaults across Vitals, Recovery, Sleep, and Activity", () => {
      const vitals = deriveVitalsData({
        now: 1796650000000,
        isConnected: false,
        isStreaming: false,
        isSimulatorActive: false,
        activeDeviceId: null,
        liveMetrics: baseLiveMetrics(),
        persistedHr: [],
        latestSkinTemp: null,
        latestSpO2: null,
        persistedPrvRmssd: null,
      });

      expect(vitals.hasData).toBe(false);
      expect(vitals.currentBpm).toBeNull();
      expect(vitals.restingBpm).toBeNull();
      expect(vitals.spO2).toBeNull();
      expect(vitals.skinTempCelsius).toBeNull();
      expect(vitals.prvRmssd).toBeNull();
      expect(vitals.motionStatus).toBeNull();
      expect(vitals.provenance.hr.status).toBe("unavailable");

      const rec = deriveRecoveryData({
        summaries: [],
        sleepSessions: [],
        isSimulatorActive: false,
        activeDeviceId: null,
      });
      expect(rec).toEqual(emptyRecoveryData);
      expect(rec.recoveryScore).toBeNull();
      expect(rec.recommendation).toBeNull();

      const sleep = deriveSleepData({
        sessions: [],
        isSimulatorActive: false,
        activeDeviceId: null,
      });
      expect(sleep).toEqual(emptySleepData);
      expect(sleep.status).toBe("no_data");
      expect(sleep.sleepScore).toBeNull();
      expect(sleep.totalSleepMinutes).toBeNull();

      const activity = deriveActivityData({
        imuSamples: [],
        sessions: [],
        isStreaming: false,
        isSimulatorActive: false,
        activeDeviceId: null,
        liveSteps: null,
        liveActivityLevel: null,
        weightKg: null,
      });
      expect(activity).toEqual(emptyActivityData);
      expect(activity.activityIndex).toBeNull();
      expect(activity.energyKj).toBeNull();
      expect(activity.stepCount).toBeNull();
    });

    it("never promotes historical IndexedDB BPM or Temp into live vitals when disconnected or invalid", () => {
      const now = 1796650000000;
      const pastHr: HeartRateRecord[] = Array.from({ length: 6 }, (_, i) => ({
        id: `11111111-1111-4111-8111-00000000000${i}`,
        timestamp: now - 3600_000 + i * 1000,
        deviceId: "AVERA-V2-REAL",
        source: "ble",
        bpm: 64 + i,
      }));
      const pastTemp: SkinTemperatureRecord = {
        id: "22222222-2222-4222-8222-000000000001",
        timestamp: now - 3600_000,
        deviceId: "AVERA-V2-REAL",
        source: "ble",
        celsius: 33.4,
        isEstimate: false,
      };

      const disconnected = deriveVitalsData({
        now,
        isConnected: false,
        isStreaming: false,
        isSimulatorActive: false,
        activeDeviceId: null,
        liveMetrics: baseLiveMetrics(),
        persistedHr: pastHr,
        latestSkinTemp: pastTemp,
        latestSpO2: null,
        persistedPrvRmssd: null,
      });

      expect(disconnected.hasLiveData).toBe(false);
      expect(disconnected.hasHistoricalData).toBe(true);
      expect(disconnected.currentBpm).toBeNull();
      expect(disconnected.skinTempCelsius).toBeNull();
      expect(disconnected.historicalSkinTempCelsius).toBe(33.4);
      expect(disconnected.provenance.hr.status).toBe("unavailable");
      expect(disconnected.provenance.historicalSkinTemp.status).toBe("historical_hardware");

      // Connected + finger removed -> optical invalid while TMP117 stays live!
      const live = baseLiveMetrics();
      live.liveDeviceId = "AVERA-V2-REAL";
      live.liveSource = "ble";
      live.liveFingerDetected = false;
      live.liveSignalQuality = "invalid";
      live.liveSkinTemp = 33.6;
      live.liveSkinTempAt = now - 500;
      live.liveSkinTempSource = "ble";

      const noContact = deriveVitalsData({
        now,
        isConnected: true,
        isStreaming: true,
        isSimulatorActive: false,
        activeDeviceId: "AVERA-V2-REAL",
        liveMetrics: live,
        persistedHr: pastHr,
        latestSkinTemp: pastTemp,
        latestSpO2: null,
        persistedPrvRmssd: null,
      });

      expect(noContact.provenance.hr.status).toBe("invalid");
      expect(noContact.provenance.spO2.status).toBe("invalid");
      expect(noContact.currentBpm).toBeNull();
      expect(noContact.spO2).toBeNull();
      expect(noContact.provenance.skinTemp.status).toBe("live_hardware");
      expect(noContact.skinTempCelsius).toBe(33.6);
    });
  });

  describe("2. Invalid & Stale Measurements", () => {
    it("marks stale live readings stale and rejects corrupted/zero-duration records", () => {
      const now = 1796650000000;
      const staleHr = resolveLiveMetric({
        value: 72,
        unit: "bpm",
        source: "ble",
        deviceId: "AVERA-V2-REAL",
        timestamp: now - 20_000,
        isStreaming: true,
        now,
      });
      expect(staleHr.status).toBe("stale");
      expect(staleHr.isStale).toBe(true);
      expect(staleHr.isValid).toBe(false);

      const histNaN = resolveHistoricalMetric({
        value: Number.NaN,
        unit: "bpm",
        source: "ble",
        deviceId: "AVERA-V2-REAL",
        timestamp: now,
      });
      expect(histNaN.status).toBe("unavailable");
      expect(histNaN.value).toBeNull();

      useMetricsStore.getState().setLiveHr(Number.NaN);
      useMetricsStore.getState().setLiveSkinTemp(Number.POSITIVE_INFINITY);
      expect(useMetricsStore.getState().liveHr).toBeNull();
      expect(useMetricsStore.getState().liveSkinTemp).toBeNull();

      // Zero-duration sleep session must yield "incomplete", never efficiency NaN or Infinity
      const zeroSleep: SleepSession = {
        id: "33333333-3333-4333-8333-000000000001",
        deviceId: "AVERA-V2-REAL",
        source: "ble",
        startMs: now - 1000,
        endMs: now - 1000,
        durationMinutes: 0,
        inBedMinutes: 0,
        awakeMinutes: 0,
        lightMinutes: 0,
        deepMinutes: 0,
        remMinutes: 0,
        cycles: 0,
        stages: [],
        avgHrDuringSleep: null,
        avgHrvDuringSleep: null,
        respiratoryDisturbanceIndex: null,
        isEstimate: false,
        algorithmVersion: "1.0.0",
      };
      const sleepResult = deriveSleepData({
        sessions: [zeroSleep],
        isSimulatorActive: false,
        activeDeviceId: "AVERA-V2-REAL",
      });
      expect(sleepResult.status).toBe("incomplete");
      expect(sleepResult.hasData).toBe(false);
      expect(sleepResult.sleepScore).toBeNull();

      const imuBadAndDupe: ImuSample[] = [
        {
          id: "44444444-0000-4000-8000-000000000001",
          timestamp: now,
          deviceId: "AVERA-V2-REAL",
          source: "ble",
          accelX: Number.NaN,
          accelY: 0,
          accelZ: 1,
          sampleRateHz: 10,
        },
        ...Array.from({ length: 12 }, (_, i) => ({
          id: `44444444-0000-4000-8000-00000000001${i}`,
          timestamp: now + (i % 6) * 100,
          deviceId: "AVERA-V2-REAL",
          source: "ble" as const,
          accelX: 0.01,
          accelY: 0.01,
          accelZ: 0.99,
          sampleRateHz: 10,
        })),
      ];
      const actResult = deriveActivityData({
        imuSamples: imuBadAndDupe,
        sessions: [],
        isStreaming: false,
        isSimulatorActive: false,
        activeDeviceId: "AVERA-V2-REAL",
        liveSteps: null,
        liveActivityLevel: null,
        weightKg: null,
      });
      // Only 6 unique valid timestamps -> 1 valid window (< 10 samples -> stepCount stays null, energy stays null)
      expect(actResult.samplingRateHz).toBe(10);
      expect(actResult.energyKj).toBeNull();
    });
  });

  describe("3. Recovery & Analytics Integrity", () => {
    it("withholds recovery score when overnight PRV is missing or summary is stale, and avoids baseline comparisons without 3+ days", () => {
      const now = 1796650000000;
      const singleDaySummary: DailySummary = {
        id: "55555555-0000-4000-8000-000000000001",
        date: "2026-12-07",
        deviceId: "AVERA-V2-REAL",
        recoveryScore: null,
        strain: null,
        activityIndex: 25,
        stepCount: 2400,
        activeMinutes: 20,
        restingHr: 54,
        overnightHrv: 62,
        overnightPrvRmssd: 62,
        sleepDurationMinutes: null,
        avgSpO2: null,
        avgTemperatureDeviation: null,
        avgSkinTempCelsius: 33.1,
        avgRespiratoryRate: null,
        algorithmVersion: "1.0.0",
        generatedAt: now - 1000,
      };

      const singleDayRec = deriveRecoveryData({
        summaries: [singleDaySummary],
        sleepSessions: [],
        isSimulatorActive: false,
        activeDeviceId: "AVERA-V2-REAL",
        now,
      });
      expect(singleDayRec.recoveryScore).not.toBeNull();
      expect(singleDayRec.prvBaseline).toBeNull();
      expect(singleDayRec.prvDelta).toBeNull();
      expect(singleDayRec.sleepScore).toBeNull();
      expect(singleDayRec.spO2).toBeNull();
      expect(singleDayRec.missingInputs).toContain("Sleep Score (no sleep session recorded)");

      const staleRec = deriveRecoveryData({
        summaries: [{ ...singleDaySummary, generatedAt: now - 60 * 3600_000 }],
        sleepSessions: [],
        isSimulatorActive: false,
        activeDeviceId: "AVERA-V2-REAL",
        now,
      });
      expect(staleRec.isStale).toBe(true);
      expect(staleRec.recoveryScore).toBeNull();
      expect(staleRec.recommendation).toBeNull();

      const noPrvRec = deriveRecoveryData({
        summaries: [
          { ...singleDaySummary, overnightPrvRmssd: null, overnightHrv: null, recoveryScore: 90 },
        ],
        sleepSessions: [],
        isSimulatorActive: false,
        activeDeviceId: "AVERA-V2-REAL",
        now,
      });
      expect(noPrvRec.recoveryScore).toBeNull();
    });

    it("computes genuine recovery baseline deltas with 3+ prior days and authentic Activity energy only with HR+weight", () => {
      const now = 1796650000000;
      const summaries: DailySummary[] = ["2026-12-07", "2026-12-06", "2026-12-05", "2026-12-04"].map(
        (date, idx) => ({
          id: `66666666-0000-4000-8000-00000000000${idx}`,
          date,
          deviceId: "AVERA-V2-REAL",
          recoveryScore: null,
          strain: null,
          activityIndex: 40 - idx * 5,
          stepCount: 3000,
          activeMinutes: 30,
          restingHr: idx === 0 ? 52 : 56,
          overnightHrv: idx === 0 ? 68 : 54,
          overnightPrvRmssd: idx === 0 ? 68 : 54,
          sleepDurationMinutes: null,
          avgSpO2: 98,
          avgTemperatureDeviation: null,
          avgSkinTempCelsius: 33.2,
          avgRespiratoryRate: null,
          algorithmVersion: "1.0.0",
          generatedAt: now - idx * 86400_000,
        })
      );

      const rec = deriveRecoveryData({
        summaries,
        sleepSessions: [],
        isSimulatorActive: false,
        activeDeviceId: "AVERA-V2-REAL",
        now,
      });
      expect(rec.prvBaseline).toEqual({ mean: 54, sd: 0, sampleCount: 3 });
      expect(rec.prvDelta).toBe(14);
      expect(rec.rhrDelta).toBe(-4);
      expect(rec.previousActivityIndex).toBe(35);

      const runSession: ActivitySession = {
        id: "77777777-0000-4000-8000-000000000001",
        deviceId: "AVERA-V2-REAL",
        source: "ble",
        type: "run",
        startMs: now - 3600_000,
        endMs: now - 1800_000,
        durationMinutes: 30,
        strain: 8.5,
        avgHr: 155,
        maxHr: 176,
        hrZones: [],
        kilojoules: null,
        algorithmVersion: "1.0.0",
      };

      const actNoWeight = deriveActivityData({
        imuSamples: [],
        sessions: [runSession],
        isStreaming: false,
        isSimulatorActive: false,
        activeDeviceId: "AVERA-V2-REAL",
        liveSteps: null,
        liveActivityLevel: null,
        weightKg: null,
      });
      expect(actNoWeight.energyKj).toBeNull();

      const actWithWeight = deriveActivityData({
        imuSamples: [],
        sessions: [runSession],
        isStreaming: false,
        isSimulatorActive: false,
        activeDeviceId: "AVERA-V2-REAL",
        liveSteps: null,
        liveActivityLevel: null,
        weightKg: 70,
      });
      // MET=9 at 155 bpm -> 9 * 70 * 0.5h * 4.184 = 1318.0 kJ
      expect(actWithWeight.energyKj).toBeCloseTo(1318.0, 1);
    });
  });

  describe("4. Simulator & Hardware Source Isolation", () => {
    it("isolates simulator records from hardware dashboards and clears live state when switching transports", async () => {
      const now = 1796650000000;
      const simHr: HeartRateRecord = {
        id: "88888888-0000-4000-8000-000000000001",
        timestamp: now - 5000,
        deviceId: "sim-aevra-001",
        source: "simulator",
        bpm: 152,
      };
      const hwHr: HeartRateRecord = {
        id: "88888888-0000-4000-8000-000000000002",
        timestamp: now - 5000,
        deviceId: "AVERA-V2-BAND1",
        source: "ble",
        bpm: 66,
      };
      const band2Hr: HeartRateRecord = {
        id: "88888888-0000-4000-8000-000000000003",
        timestamp: now - 4000,
        deviceId: "AVERA-V2-BAND2",
        source: "usb_serial",
        bpm: 74,
      };

      const hwViewBand1 = deriveVitalsData({
        now,
        isConnected: true,
        isStreaming: false,
        isSimulatorActive: false,
        activeDeviceId: "AVERA-V2-BAND1",
        liveMetrics: baseLiveMetrics(),
        persistedHr: [simHr, hwHr, band2Hr],
        latestSkinTemp: null,
        latestSpO2: null,
        persistedPrvRmssd: null,
      });
      expect(hwViewBand1.hrHistory.map((h) => h.bpm)).toEqual([66]);

      const simView = deriveVitalsData({
        now,
        isConnected: true,
        isStreaming: false,
        isSimulatorActive: true,
        activeDeviceId: "sim-aevra-001",
        liveMetrics: baseLiveMetrics(),
        persistedHr: [simHr, hwHr, band2Hr],
        latestSkinTemp: null,
        latestSpO2: null,
        persistedPrvRmssd: null,
      });
      expect(simView.hrHistory.map((h) => h.bpm)).toEqual([152]);

      deviceManager.useSimulator();
      useMetricsStore.getState().setLiveHr(155, 0.9, { source: "simulator", timestamp: now });
      expect(useMetricsStore.getState().liveHr).toBe(155);

      deviceManager.useBle("AVERA-V2-BAND1");
      expect(useMetricsStore.getState().liveHr).toBeNull();
      expect(useDeviceStore.getState().deviceState.isSimulated).toBe(false);
    });
  });

  describe("5. Honest JSON & CSV Export", () => {
    it("exports genuine persisted datasets with null preservation, excludes hardcoded Oct-2026 fake rows, and separates simulator records", async () => {
      const ts = 1796644800000;
      const raw: TelemetryDatasets = {
        ...emptyDatasets(),
        heartRate: [
          {
            id: "99999999-0000-4000-8000-000000000001",
            timestamp: ts,
            deviceId: "AVERA-V2-REAL",
            source: "ble",
            bpm: 64,
            quality: "good",
          },
          {
            id: "99999999-0000-4000-8000-000000000002",
            timestamp: ts + 1000,
            deviceId: "sim-aevra-001",
            source: "simulator",
            bpm: 150,
          },
        ],
        dailySummaries: [
          {
            id: "99999999-0000-4000-8000-000000000003",
            date: "2026-12-07",
            deviceId: "AVERA-V2-REAL",
            recoveryScore: null,
            strain: null,
            activityIndex: null,
            stepCount: null,
            activeMinutes: null,
            restingHr: 58,
            overnightHrv: null,
            overnightPrvRmssd: null,
            sleepDurationMinutes: null,
            avgSpO2: null,
            avgTemperatureDeviation: null,
            avgSkinTempCelsius: 33.2,
            avgRespiratoryRate: null,
            algorithmVersion: "1.0.0",
            generatedAt: ts,
          },
        ],
      };

      const hwJson = buildJsonExportArchive(raw, { name: "Test" }, { includeSimulator: false });
      expect(hwJson.metadata.containsSimulatorData).toBe(false);
      expect(hwJson.metadata.totalExportedRecords).toBe(2);
      expect(hwJson.measurements.heartRate).toHaveLength(1);
      expect(hwJson.measurements.heartRate[0].bpm).toBe(64);
      expect(hwJson.dailySummaries[0].recoveryScore).toBeNull();
      expect(JSON.stringify(hwJson)).not.toContain("2026-10-31");

      const hwCsv = buildCsvExportString(raw, { includeSimulator: false });
      expect(hwCsv.metadata.totalExportedRecords).toBe(2);
      expect(hwCsv.csv).not.toContain("2026-10-31");
      expect(hwCsv.csv).not.toContain("sim-aevra-001");
      const lines = hwCsv.csv.split("\n");
      expect(lines).toHaveLength(3);
      // Summary row leaves empty strings for unmeasured sleep/recovery/strain rather than converting null -> 0
      const summaryRowCells = lines[1].split(",");
      expect(summaryRowCells[0]).toBe("daily_summary");
      expect(summaryRowCells[16]).toBe("");
      expect(summaryRowCells[22]).toBe("");

      const allCsv = buildCsvExportString(raw, { includeSimulator: true });
      expect(allCsv.metadata.containsSimulatorData).toBe(true);
      expect(allCsv.metadata.totalExportedRecords).toBe(3);
      expect(allCsv.csv).toContain("sim-aevra-001,simulator,true");

      const emptyCsv = buildCsvExportString(emptyDatasets(), { includeSimulator: false });
      expect(emptyCsv.metadata.totalExportedRecords).toBe(0);
      expect(emptyCsv.csv.split("\n")).toHaveLength(1);

      await expect(generateTelemetryJsonExport()).rejects.toThrow(/IndexedDB/i);
      await expect(generateTelemetryCsvExport()).rejects.toThrow(/IndexedDB/i);
    });
  });
});
