import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useSyncStore } from "@/lib/sync/sync-store";

interface MockTableState<T extends Record<string, unknown>> {
  keyField: string | string[];
  rows: Map<string, T>;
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
    filter: (pred: (item: T) => boolean) => makeCollection(items.filter(pred)),
    reverse: () => makeCollection([...items].reverse()),
    modify: async (patch: Partial<T>) => {
      for (const item of items) Object.assign(item, patch);
      return items.length;
    },
    delete: async () => {
      for (const item of items) state.rows.delete(makeKey(state.keyField, item));
      return items.length;
    },
  });

  return {
    clear() {
      state.rows.clear();
    },
    async put(item: T) {
      state.rows.set(makeKey(state.keyField, item), { ...item });
    },
    async bulkPut(items: T[]) {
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
    orderBy(field: string) {
      const sorted = Array.from(state.rows.values()).sort((a, b) =>
        String(a[field] ?? "").localeCompare(String(b[field] ?? ""))
      );
      return makeCollection(sorted);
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
  transaction: async (_mode: string, _tables: unknown, fn: () => Promise<unknown>) => fn(),
}));

vi.mock("@/lib/db/client/dexie", () => ({
  db: mockDexie,
}));

import { TelemetryFlusher } from "@/lib/persistence/telemetry-flusher";
import { aggregateDailyMetrics } from "@/lib/persistence/daily-aggregator";
import {
  quarantineSimulatorSyncQueue,
  syncPendingRecords,
} from "@/lib/sync/sync-client";
import {
  heartRateRepo,
  sleepRepo,
  activityRepo,
} from "@/lib/db/client/repositories";
import { deviceManager } from "@/lib/devices/device-manager";
import { localDateString } from "@/lib/utils";

describe("P0 Phase 3B Client-Side Simulator Containment", () => {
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

  it("1-4 & 10. keeps simulator HR, pulse intervals, SpO2, and temperature locally in IndexedDB while blocking syncQueue", async () => {
    const flusher = new TelemetryFlusher();
    const ts = new Date(2026, 11, 7, 10, 0, 0).getTime();

    // Test even when simulator shares deviceId "AVERA-ARM-01"
    flusher.ingest({
      type: "heart_rate",
      data: {
        id: "11111111-1111-4111-8111-000000000001",
        timestamp: ts,
        deviceId: "AVERA-ARM-01",
        source: "simulator",
        bpm: 152,
        quality: "fair",
      },
    });
    flusher.ingest({
      type: "pulse_interval",
      data: {
        id: "11111111-1111-4111-8111-000000000002",
        timestamp: ts,
        deviceId: "AVERA-ARM-01",
        source: "simulator",
        intervalMs: 410,
        artifactFlag: false,
      },
    });
    flusher.ingest({
      type: "spo2",
      data: {
        id: "11111111-1111-4111-8111-000000000003",
        timestamp: ts,
        deviceId: "AVERA-ARM-01",
        source: "simulator",
        percent: 96,
        isEstimate: true,
      },
    });
    flusher.ingest({
      type: "skin_temperature",
      data: {
        id: "11111111-1111-4111-8111-000000000004",
        timestamp: ts,
        deviceId: "AVERA-ARM-01",
        source: "simulator",
        celsius: 34.1,
        isEstimate: false,
      },
    });

    await flusher.flush();

    expect(await mockDexie.heartRate.toArray()).toHaveLength(1);
    expect(await mockDexie.pulseIntervals.toArray()).toHaveLength(1);
    expect(await mockDexie.spO2.toArray()).toHaveLength(1);
    expect(await mockDexie.temperature.toArray()).toHaveLength(1);
    expect(await mockDexie.syncQueue.toArray()).toEqual([]);

    // Scenario 10: local simulator history remains queryable when requested, excluded by default for hardware
    expect(await heartRateRepo.queryRange(ts - 1000, ts + 1000)).toEqual([]);
    const simHistory = await heartRateRepo.queryRange(ts - 1000, ts + 1000, {
      includeSimulator: true,
      simulatorOnly: true,
    });
    expect(simHistory).toHaveLength(1);
    expect(simHistory[0].bpm).toBe(152);
  });

  it("5-6. prevents simulator IMU/sleep/activity records from generating cloud-uploadable summaries or session queue entries", async () => {
    const flusher = new TelemetryFlusher();
    const ts = new Date(2026, 11, 7, 11, 0, 0).getTime();
    const dateStr = localDateString(new Date(ts));

    for (let i = 0; i < 15; i++) {
      flusher.ingest({
        type: "imu_sample",
        data: {
          id: `22222222-2222-4222-8222-0000000000${String(i).padStart(2, "0")}`,
          timestamp: ts + i * 20,
          deviceId: "AVERA-ARM-01",
          source: "simulator",
          accelX: 1.2,
          accelY: 0.9,
          accelZ: 0.1,
          sampleRateHz: 50,
        },
      });
    }
    await flusher.flush();

    // Hardware aggregation for shared deviceId must ignore simulator samples cleanly
    const hwSummary = await aggregateDailyMetrics("AVERA-ARM-01", dateStr);
    expect(hwSummary).toBeNull();

    // Explicit simulator aggregation writes local DailySummary marked source="simulator" without entering syncQueue
    const simSummary = await aggregateDailyMetrics(
      "AVERA-ARM-01",
      dateStr,
      {},
      { simulatorOnly: true }
    );
    expect(simSummary).not.toBeNull();
    expect(simSummary?.source).toBe("simulator");
    expect(simSummary?.isSimulated).toBe(true);
    expect(await mockDexie.syncQueue.toArray()).toEqual([]);

    await sleepRepo.add({
      id: "33333333-3333-4333-8333-000000000001",
      deviceId: "AVERA-ARM-01",
      source: "simulator",
      startMs: ts - 28800_000,
      endMs: ts,
      durationMinutes: 460,
      inBedMinutes: 480,
      awakeMinutes: 20,
      lightMinutes: 240,
      deepMinutes: 100,
      remMinutes: 120,
      cycles: 4,
      stages: [],
      avgHrDuringSleep: 52,
      avgHrvDuringSleep: 64,
      respiratoryDisturbanceIndex: null,
      isEstimate: true,
      algorithmVersion: "1.0.0",
    });

    await activityRepo.add({
      id: "33333333-3333-4333-8333-000000000002",
      deviceId: "AVERA-ARM-01",
      source: "simulator",
      type: "run",
      startMs: ts,
      endMs: ts + 1800_000,
      durationMinutes: 30,
      strain: 12.1,
      avgHr: 150,
      maxHr: 170,
      hrZones: [],
      kilojoules: null,
      algorithmVersion: "1.0.0",
    });

    expect(await mockDexie.sleepSessions.toArray()).toHaveLength(1);
    expect(await mockDexie.activitySessions.toArray()).toHaveLength(1);
    expect(await mockDexie.syncQueue.toArray()).toEqual([]);
  });

  it("7-9. quarantines pre-queued simulator entries while preserving local data, and syncs genuine BLE records on AVERA-ARM-01 cleanly", async () => {
    const ts = new Date(2026, 11, 7, 12, 0, 0).getTime();

    const simHrId = "44444444-4444-4444-8444-000000000001";
    const bleHrId = "44444444-4444-4444-8444-000000000002";

    // Simulate legacy database state where BOTH simulator and BLE share AVERA-ARM-01 and sit in syncQueue
    await mockDexie.heartRate.bulkPut([
      {
        id: simHrId,
        timestamp: ts,
        deviceId: "AVERA-ARM-01",
        source: "simulator",
        bpm: 158,
      },
      {
        id: bleHrId,
        timestamp: ts + 1000,
        deviceId: "AVERA-ARM-01",
        source: "ble",
        bpm: 64,
      },
    ]);

    await mockDexie.syncQueue.bulkPut([
      {
        id: "queue-sim-1",
        entityType: "heart_rate",
        entityId: simHrId,
        direction: "upload",
        status: "pending",
        localVersion: 1,
        remoteVersion: null,
        createdAt: ts,
        syncedAt: null,
        errorMessage: null,
      },
      {
        id: "queue-ble-1",
        entityType: "heart_rate",
        entityId: bleHrId,
        direction: "upload",
        status: "pending",
        localVersion: 1,
        remoteVersion: null,
        createdAt: ts + 1000,
        syncedAt: null,
        errorMessage: null,
      },
    ]);

    deviceManager.useSimulator();
    deviceManager.useBle("AVERA-ARM-01");

    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      const parsed = JSON.parse(init.body as string);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          accepted: parsed.entities.map((e: { data: { id: string } }) => e.data.id),
          conflicts: [],
          rejected: [],
          serverTime: Date.now(),
        }),
      };
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const quarantine = await quarantineSimulatorSyncQueue();
    expect(quarantine.quarantinedCount).toBe(1);

    // Local simulator record MUST remain untouched in IndexedDB!
    expect(await mockDexie.heartRate.get(simHrId)).toBeDefined();

    const syncRes = await syncPendingRecords({ deviceId: "AVERA-ARM-01" });
    expect(syncRes.success).toBe(true);
    expect(syncRes.syncedCount).toBe(1);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sentPayload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sentPayload.entities).toHaveLength(1);
    expect(sentPayload.entities[0].data.id).toBe(bleHrId);
    expect(sentPayload.entities[0].data.source).toBe("ble");
    expect(sentPayload.entities[0].data.deviceId).toBe("AVERA-ARM-01");
  });
});
