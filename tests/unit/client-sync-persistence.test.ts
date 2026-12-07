import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useSyncStore } from "@/lib/sync/sync-store";

interface MockTableState<T extends Record<string, unknown>> {
  keyField: string | string[];
  rows: Map<string, T>;
  failWrites: boolean;
}

function makeKey(keyField: string | string[], item: Record<string, unknown>): string {
  if (Array.isArray(keyField)) {
    return JSON.stringify(keyField.map((k) => item[k]));
  }
  return String(item[keyField]);
}

function createMockTable<T extends Record<string, unknown>>(keyField: string | string[]) {
  const state: MockTableState<T> = {
    keyField,
    rows: new Map(),
    failWrites: false,
  };

  const makeCollection = (items: T[]) => ({
    toArray: async () => [...items],
    first: async () => items[0],
    last: async () => items[items.length - 1],
    count: async () => items.length,
    limit: (n: number) => ({
      toArray: async () => items.slice(0, n),
    }),
    and: (pred: (item: T) => boolean) => makeCollection(items.filter(pred)),
    modify: async (patch: Partial<T>) => {
      for (const item of items) {
        Object.assign(item, patch);
      }
      return items.length;
    },
    delete: async () => {
      for (const item of items) {
        state.rows.delete(makeKey(state.keyField, item));
      }
      return items.length;
    },
  });

  return {
    _state: state,
    clear() {
      state.rows.clear();
      state.failWrites = false;
    },
    async put(item: T) {
      if (state.failWrites) throw new Error("Simulated IndexedDB disk error");
      state.rows.set(makeKey(state.keyField, item), { ...item });
    },
    async bulkPut(items: T[]) {
      if (state.failWrites) throw new Error("Simulated IndexedDB disk error");
      for (const item of items) {
        state.rows.set(makeKey(state.keyField, item), { ...item });
      }
    },
    async bulkDelete(keys: string[]) {
      for (const k of keys) state.rows.delete(String(k));
    },
    async get(key: string | string[]) {
      const normalizedKey = Array.isArray(key) ? JSON.stringify(key) : String(key);
      const found = state.rows.get(normalizedKey);
      return found ? { ...found } : undefined;
    },
    async update(key: string, patch: Partial<T>) {
      const k = String(key);
      const existing = state.rows.get(k);
      if (!existing) return 0;
      state.rows.set(k, { ...existing, ...patch });
      return 1;
    },
    async toArray() {
      return Array.from(state.rows.values()).map((r) => ({ ...r }));
    },
    filter(pred: (item: T) => boolean) {
      return makeCollection(Array.from(state.rows.values()).filter(pred));
    },
    where(indexName: string) {
      return {
        equals: (val: unknown) =>
          makeCollection(
            Array.from(state.rows.values()).filter((r) => r[indexName] === val)
          ),
        anyOf: (vals: unknown[]) =>
          makeCollection(
            Array.from(state.rows.values()).filter((r) => vals.includes(r[indexName]))
          ),
        between: (low: number, high: number) =>
          makeCollection(
            Array.from(state.rows.values()).filter((r) => {
              const v = Number(r[indexName]);
              return v >= low && v <= high;
            })
          ),
      };
    },
  };
}

const mockDexie = vi.hoisted(() => ({
  heartRate: createMockTable<Record<string, unknown>>("id"),
  pulseIntervals: createMockTable<Record<string, unknown>>("id"),
  temperature: createMockTable<Record<string, unknown>>("id"),
  ambientTemperature: createMockTable<Record<string, unknown>>("id"),
  spO2: createMockTable<Record<string, unknown>>("id"),
  imuSamples: createMockTable<Record<string, unknown>>("id"),
  sleepSessions: createMockTable<Record<string, unknown>>("id"),
  activitySessions: createMockTable<Record<string, unknown>>("id"),
  dailySummaries: createMockTable<Record<string, unknown>>(["date", "deviceId"]),
  syncQueue: createMockTable<Record<string, unknown>>("id"),
  transaction: async (_mode: string, _tables: unknown, fn: () => Promise<unknown>) => {
    return fn();
  },
}));

vi.mock("@/lib/db/client/dexie", () => ({
  db: mockDexie,
}));

import { TelemetryFlusher } from "@/lib/persistence/telemetry-flusher";
import { aggregateDailyMetrics } from "@/lib/persistence/daily-aggregator";
import { syncPendingRecords } from "@/lib/sync/sync-client";
import { sleepRepo, activityRepo } from "@/lib/db/client/repositories";
import { localDateString } from "@/lib/utils";

describe("P0 Phase 2: Client Persistence, Aggregation, and Reliable Cloud Sync", () => {
  const originalEnv = { ...process.env };
  const originalWindow = globalThis.window;
  const originalIndexedDb = globalThis.indexedDB;
  const originalNavigator = globalThis.navigator;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    Object.values(mockDexie).forEach((t) => {
      if (t && typeof t === "object" && "clear" in t && typeof t.clear === "function") {
        t.clear();
      }
    });
    process.env = {
      ...originalEnv,
      NEXT_PUBLIC_CLOUD_SYNC_ENABLED: "true",
    };
    useSyncStore.setState({
      syncState: "idle",
      pendingCount: 0,
      lastSyncedAt: null,
      errorMessage: null,
    });
    (globalThis as Record<string, unknown>).window = {};
    (globalThis as Record<string, unknown>).indexedDB = {};
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { onLine: true },
    });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    (globalThis as Record<string, unknown>).window = originalWindow;
    (globalThis as Record<string, unknown>).indexedDB = originalIndexedDb;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: originalNavigator,
    });
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("restores TelemetryFlusher queues on IndexedDB write failure, records honest IMU rate (10 Hz after 5:1 decimation), and flushes on recovery", async () => {
    const flusher = new TelemetryFlusher();
    const ts = new Date(2026, 11, 7, 9, 30, 0).getTime();

    flusher.ingest({
      type: "heart_rate",
      data: {
        id: "11111111-1111-4111-8111-111111111111",
        timestamp: ts,
        deviceId: "AVERA-V2-BLE",
        source: "ble",
        bpm: 64,
        confidence: 0.9,
        quality: "good",
      },
    });
    flusher.ingest({
      type: "spo2",
      data: {
        id: "22222222-2222-4222-8222-222222222222",
        timestamp: ts,
        deviceId: "AVERA-V2-BLE",
        source: "ble",
        percent: 98,
        isEstimate: true,
      },
    });
    for (let i = 0; i < 10; i++) {
      flusher.ingest({
        type: "imu_sample",
        data: {
          id: `33333333-3333-4333-8333-00000000000${i}`,
          timestamp: ts + i * 20,
          deviceId: "AVERA-V2-BLE",
          source: "ble",
          accelX: 0.01,
          accelY: 0.02,
          accelZ: 1.0,
          sampleRateHz: 50,
        },
      });
    }

    expect(flusher.getQueueLengths().imu).toBe(2);

    mockDexie.syncQueue._state.failWrites = true;
    await flusher.flush();

    expect(flusher.getLastPersistenceError()).toContain("Simulated IndexedDB disk error");
    // Data must NOT be dropped silently from in-memory queues
    expect(flusher.getQueueLengths().hr).toBe(1);
    expect(flusher.getQueueLengths().spo2).toBe(1);
    expect(flusher.getQueueLengths().imu).toBe(2);

    mockDexie.syncQueue._state.failWrites = false;
    await flusher.flush();

    expect(flusher.getLastPersistenceError()).toBeNull();
    expect(flusher.getQueueLengths().hr).toBe(0);
    expect(flusher.getQueueLengths().spo2).toBe(0);
    expect(flusher.getQueueLengths().imu).toBe(0);

    const savedImu = await mockDexie.imuSamples.toArray();
    expect(savedImu).toHaveLength(2);
    expect(savedImu[0].sampleRateHz).toBe(10);

    const queueItems = await mockDexie.syncQueue.toArray();
    expect(queueItems).toHaveLength(2);
    expect(queueItems.map((q) => q.entityType).sort()).toEqual(["heart_rate", "spo2"]);
  });

  it("aggregates daily metrics per device using local date boundaries without fabricating sleepScore/spO2/RHR", async () => {
    const flusher = new TelemetryFlusher();
    const targetDay = new Date(2026, 11, 7, 10, 0, 0).getTime();

    for (let i = 0; i < 5; i++) {
      flusher.ingest({
        type: "skin_temperature",
        data: {
          id: `44444444-4444-4444-8444-00000000000${i}`,
          timestamp: targetDay + i * 1000,
          deviceId: "DEV-A",
          source: "ble",
          celsius: 33.4,
          isEstimate: true,
        },
      });
    }

    // Add record for a DIFFERENT device ("DEV-B") that must NOT leak into DEV-A summary
    flusher.ingest({
      type: "spo2",
      data: {
        id: "55555555-5555-4555-8555-000000000099",
        timestamp: targetDay,
        deviceId: "DEV-B",
        source: "ble",
        percent: 88,
        isEstimate: true,
      },
    });

    await flusher.flush();

    const dateStr = localDateString(new Date(targetDay));
    const summaryA = await aggregateDailyMetrics("DEV-A", dateStr);
    expect(summaryA).not.toBeNull();
    expect(summaryA!.deviceId).toBe("DEV-A");
    expect(summaryA!.avgSkinTempCelsius).toBe(33.4);
    expect(summaryA!.avgSpO2).toBeNull();
    expect(summaryA!.restingHr).toBeNull();
    expect(summaryA!.sleepDurationMinutes).toBeNull();
    expect(summaryA!.recoveryScore).toBeNull();
    expect(summaryA!.stepCount).toBeNull();
    expect(summaryA!.activeMinutes).toBeNull();
  });

  it("enqueues sleep & activity sessions via repos and syncs multi-device batches preserving deviceId, partial errors, and retry safety", async () => {
    const startMs = new Date(2026, 11, 7, 6, 0, 0).getTime();
    await sleepRepo.add({
      id: "66666666-6666-4666-8666-666666666661",
      deviceId: "AVERA-SLEEP-01",
      source: "ble",
      startMs,
      endMs: startMs + 7 * 3600000,
      durationMinutes: 420,
      inBedMinutes: 440,
      awakeMinutes: 20,
      lightMinutes: 220,
      deepMinutes: 100,
      remMinutes: 100,
      cycles: 4,
      stages: [],
      avgHrDuringSleep: 52,
      avgHrvDuringSleep: 64,
      respiratoryDisturbanceIndex: null,
      isEstimate: true,
      algorithmVersion: "1.0.0",
    });

    await activityRepo.add({
      id: "66666666-6666-4666-8666-666666666662",
      deviceId: "AVERA-RUN-02",
      source: "usb_serial",
      type: "run",
      startMs: startMs + 9 * 3600000,
      endMs: startMs + 10 * 3600000,
      durationMinutes: 60,
      strain: 13.5,
      avgHr: 148,
      maxHr: 174,
      hrZones: [],
      kilojoules: 1950,
      algorithmVersion: "1.0.0",
    });

    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: async () => ({ error: "Service temporarily unavailable" }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const firstAttempt = await syncPendingRecords();
    expect(firstAttempt.success).toBe(false);
    expect(firstAttempt.remainingCount).toBe(2);
    expect(useSyncStore.getState().syncState).toBe("error");

    const stillPending = await mockDexie.syncQueue.toArray();
    expect(stillPending.every((q) => q.status === "pending")).toBe(true);

    // 2. Retry succeeds and preserves individual deviceIds & concurrent version updates
    let capturedBody: {
      deviceId: string;
      entities: { type: string; data: Record<string, unknown>; localVersion: number }[];
    } | null = null;

    fetchMock.mockImplementationOnce(async (_url: string, init: RequestInit) => {
      capturedBody = JSON.parse(init.body as string);
      // Simulate concurrent local bump on activity_session while v1 upload is in-flight
      const actQueue = (await mockDexie.syncQueue.toArray()).find(
        (q) => q.entityId === "66666666-6666-4666-8666-666666666662"
      )!;
      await mockDexie.syncQueue.update(actQueue.id as string, { localVersion: 2 });

      return {
        ok: true,
        status: 200,
        json: async () => ({
          accepted: [
            "66666666-6666-4666-8666-666666666661",
            "66666666-6666-4666-8666-666666666662",
          ],
          conflicts: [],
          rejected: [],
          serverTime: Date.now(),
        }),
      };
    });

    const secondAttempt = await syncPendingRecords();
    expect(secondAttempt.success).toBe(true);
    expect(secondAttempt.syncedCount).toBe(2);
    expect(capturedBody).not.toBeNull();
    expect(capturedBody!.entities).toHaveLength(2);
    expect(capturedBody!.entities[0].data.deviceId).toBe("AVERA-SLEEP-01");
    expect(capturedBody!.entities[1].data.deviceId).toBe("AVERA-RUN-02");

    // Sleep session (version unchanged) becomes synced; Activity session (bumped to v2 in-flight) remains pending!
    const afterRows = await mockDexie.syncQueue.toArray();
    const sleepRow = afterRows.find((r) => r.entityType === "sleep_session")!;
    const actRow = afterRows.find((r) => r.entityType === "activity_session")!;
    expect(sleepRow.status).toBe("synced");
    expect(actRow.status).toBe("pending");
    expect(actRow.localVersion).toBe(2);
  });

  it("blocks cloud network calls when NEXT_PUBLIC_CLOUD_SYNC_ENABLED is disabled", async () => {
    process.env.NEXT_PUBLIC_CLOUD_SYNC_ENABLED = "false";
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const result = await syncPendingRecords();
    expect(result.success).toBe(false);
    expect(result.error).toBe("Cloud sync is disabled");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
