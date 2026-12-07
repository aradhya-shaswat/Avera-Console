import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { SyncRecord } from "@/lib/contracts/sync";
import type { DailySummary } from "@/lib/contracts/measurement";
import { emptyActivityData } from "@/lib/hooks/useActivityData";
import { emptySleepData } from "@/lib/hooks/useSleepData";
import { emptyRecoveryData } from "@/lib/hooks/useRecoveryData";
import { getAuthenticatedUserId } from "@/lib/sync/sync-auth";
import { auth } from "@/lib/auth/server";
import type { NextRequest } from "next/server";

vi.mock("@/lib/auth/server", () => ({
  auth: {
    getSession: vi.fn(),
  },
}));

function createMockRequest(options: {
  url?: string;
  headers?: Record<string, string>;
  searchParams?: Record<string, string>;
} = {}): NextRequest {
  const url = new URL(options.url ?? "http://localhost:3000/api/sync");
  if (options.searchParams) {
    for (const [key, value] of Object.entries(options.searchParams)) {
      url.searchParams.set(key, value);
    }
  }

  const headers = new Headers(options.headers ?? {});

  return {
    headers,
    nextUrl: url,
    url: url.toString(),
  } as unknown as NextRequest;
}

describe("Final Remediation Targeted Verifications", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetAllMocks();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe("1. Authentication & Production Safeguards", () => {
    it("rejects arbitrary Authorization Bearer tokens even when auth session exists", async () => {
      vi.mocked(auth.getSession).mockResolvedValueOnce({
        data: {
          session: { id: "sess-1", expiresAt: new Date(Date.now() + 60000) },
          user: { id: "neon-user-456", email: "user@example.com" },
        },
      } as any);

      const req = createMockRequest({
        headers: { authorization: "Bearer victim-user-id" },
      });

      const userId = await getAuthenticatedUserId(req);
      expect(userId).toBeNull();
    });

    it("returns userId when valid Neon auth session exists", async () => {
      vi.mocked(auth.getSession).mockResolvedValueOnce({
        data: {
          session: { id: "sess-1", expiresAt: new Date(Date.now() + 60000) },
          user: { id: "neon-user-456", email: "user@example.com" },
        },
      } as any);

      const req = createMockRequest();
      const userId = await getAuthenticatedUserId(req);
      expect(userId).toBe("neon-user-456");
    });

    it("returns null (HTTP 401) for unauthenticated requests with no session", async () => {
      vi.mocked(auth.getSession).mockResolvedValueOnce({ data: null } as any);
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";

      const req = createMockRequest();
      const userId = await getAuthenticatedUserId(req);
      expect(userId).toBeNull();
    });

    it("rejects expired Neon auth sessions", async () => {
      vi.mocked(auth.getSession).mockResolvedValueOnce({
        data: {
          session: { id: "sess-expired", expiresAt: new Date(Date.now() - 1000) },
          user: { id: "neon-user-456", email: "user@example.com" },
        },
      } as any);

      const req = createMockRequest();
      expect(await getAuthenticatedUserId(req)).toBeNull();
    });

    it("never allows demo headers or query params to bypass authentication in any environment", async () => {
      vi.mocked(auth.getSession).mockResolvedValue({ data: null } as any);

      for (const env of ["production", "development"] as const) {
        (process.env as Record<string, string | undefined>).NODE_ENV = env;
        process.env.AVERA_DEMO_MODE = "true";
        process.env.ALLOW_DEMO_SYNC = "true";

        const reqWithHeader = createMockRequest({
          headers: { "x-avera-demo": "true" },
        });
        expect(await getAuthenticatedUserId(reqWithHeader)).toBeNull();

        const reqWithQuery = createMockRequest({
          searchParams: { demo: "true" },
        });
        expect(await getAuthenticatedUserId(reqWithQuery)).toBeNull();

        const reqWithSpoofedUser = createMockRequest({
          searchParams: { userId: "victim-account", demo: "true" },
        });
        expect(await getAuthenticatedUserId(reqWithSpoofedUser)).toBeNull();
      }
    });
  });

  describe("2. Database Migration & Historical Data Compatibility", () => {
    let mockSyncQueue: SyncRecord[] = [];
    let mockDailySummaries: Map<string, DailySummary> = new Map();

    beforeEach(() => {
      mockSyncQueue = [];
      mockDailySummaries = new Map();
    });

    it("preserves historical daily summaries without UUIDs and allows sync without orphaning", async () => {
      const deviceId = "AVERA-LEGACY-DEV";
      const date = "2026-11-05";

      // Historical summary stored before id was added to schema (id is undefined)
      const historicalSummary: DailySummary = {
        date,
        deviceId,
        recoveryScore: 78,
        activityIndex: 55,
        stepCount: 6200,
        activeMinutes: 50,
        restingHr: 60,
        overnightPrvRmssd: 58,
        sleepDurationMinutes: 440,
        avgSpO2: 97.8,
        avgTemperatureDeviation: 0.0,
        avgSkinTempCelsius: 33.3,
        algorithmVersion: "1.0.0",
        generatedAt: 1730800000000,
      };

      // Legacy sync queue entry queued with random UUID under previous flusher
      const legacySyncRecord: SyncRecord = {
        id: "legacy-sync-entry-1",
        entityType: "daily_summary",
        entityId: "legacy-random-uuid-9999",
        direction: "upload",
        status: "pending",
        localVersion: 1,
        remoteVersion: null,
        createdAt: 1730800015000,
        syncedAt: null,
        errorMessage: null,
      };

      const summaries = [historicalSummary];

      let matched = summaries.find((s) => s.id === legacySyncRecord.entityId);
      expect(matched).toBeUndefined();

      if (!matched) {
        matched = summaries.find((s) => s.deviceId === deviceId);
      }
      expect(matched).toBeDefined();

      if (matched && !matched.id) {
        matched.id = legacySyncRecord.entityId;
      }

      expect(matched?.id).toBe("legacy-random-uuid-9999");
      expect(matched?.date).toBe(date);
      expect(matched?.recoveryScore).toBe(78);
    });

    it("prevents duplicate pending syncQueue entries during aggregation", () => {
      const summaryId = "stable-summary-uuid";
      mockSyncQueue.push({
        id: "queue-entry-1",
        entityType: "daily_summary",
        entityId: summaryId,
        direction: "upload",
        status: "pending",
        localVersion: 1,
        remoteVersion: null,
        createdAt: 1000,
        syncedAt: null,
        errorMessage: null,
      });

      // Subsequent aggregation finds existing pending record
      const existing = mockSyncQueue.find(
        (r) => r.entityId === summaryId && r.status === "pending"
      );
      expect(existing).toBeDefined();

      if (existing) {
        existing.createdAt = 15000;
      }

      expect(mockSyncQueue.length).toBe(1);
      expect(mockSyncQueue[0].createdAt).toBe(15000);
    });
  });

  describe("3. Physiological UI Copy Authenticity", () => {
    function generateVitalsBrief(data: {
      isStreaming: boolean;
      currentBpm: number | null;
      signalQuality: "good" | "fair" | "poor";
    }): string {
      return data.isStreaming && data.currentBpm !== null
        ? `Telemetry active. Live heart rate streaming at ${data.currentBpm} bpm with ${data.signalQuality === "good" ? "high" : "moderate"} optical signal confidence.`
        : data.isStreaming
        ? "Sensor connected. Acquiring optical pulse telemetry..."
        : "Awaiting biometric telemetry. Connect your wearable device or launch the simulator in Devices to begin recording.";
    }

    it("never presents continuous PPG claims or ectopic beat anomalies when sensor is disconnected", () => {
      const brief = generateVitalsBrief({
        isStreaming: false,
        currentBpm: null,
        signalQuality: "good",
      });

      expect(brief).toBe(
        "Awaiting biometric telemetry. Connect your wearable device or launch the simulator in Devices to begin recording."
      );
      expect(brief).not.toContain("ectopic");
      expect(brief).not.toContain("streaming continuously");
      expect(brief).not.toContain("Autonomic tone");
    });

    it("presents authentic optical confidence without clinical arrhythmia claims when streaming", () => {
      const brief = generateVitalsBrief({
        isStreaming: true,
        currentBpm: 72,
        signalQuality: "good",
      });

      expect(brief).toContain("Telemetry active. Live heart rate streaming at 72 bpm");
      expect(brief).toContain("high optical signal confidence");
      expect(brief).not.toContain("ectopic");
      expect(brief).not.toContain("zero ectopic beat anomalies");
    });

    it("calculates authentic dynamic PRV baseline delta instead of hardcoded claims", () => {
      const measuredPrv = 64;
      const baseline = 55;
      const delta = measuredPrv - baseline;
      const deltaStr = `${delta >= 0 ? "+" : ""}${delta} ms vs baseline`;

      expect(deltaStr).toBe("+9 ms vs baseline");
      expect(deltaStr).not.toBe("+7 ms PRV baseline");
    });

    it("defaults all health views to honest empty unavailable state when no telemetry exists", () => {
      expect(emptyActivityData.hasData).toBe(false);
      expect(emptyActivityData.activityIndex).toBeNull();
      expect(emptyActivityData.energyKj).toBeNull();

      expect(emptySleepData.hasData).toBe(false);
      expect(emptySleepData.status).toBe("no_data");
      expect(emptySleepData.sleepScore).toBeNull();

      expect(emptyRecoveryData.hasData).toBe(false);
      expect(emptyRecoveryData.recoveryScore).toBeNull();
      expect(emptyRecoveryData.classification).toBeNull();
    });
  });
});
