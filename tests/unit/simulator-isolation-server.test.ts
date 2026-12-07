import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";
import {
  dailySummaries,
  heartRateRecords,
  pulseIntervalRecords,
  spo2Records,
  skinTemperatureRecords,
  sleepSessions,
  activitySessions,
} from "@/lib/db/server/schema";
import { SIMULATOR_REJECT_REASON } from "@/lib/contracts/sync";

interface StoredRow {
  id: string;
  userId: string;
  [key: string]: unknown;
}

const mockStore = vi.hoisted(() => ({
  users: new Map<string, { id: string; externalId: string }>(),
  tables: new Map<unknown, Map<string, StoredRow>>(),
  getSessionMock: vi.fn(),
  getOrCreateUserSpy: vi.fn(),
  dbInsertSpy: vi.fn(),
}));

function resetDb() {
  mockStore.users.clear();
  mockStore.tables.clear();
  mockStore.tables.set(dailySummaries, new Map());
  mockStore.tables.set(heartRateRecords, new Map());
  mockStore.tables.set(pulseIntervalRecords, new Map());
  mockStore.tables.set(spo2Records, new Map());
  mockStore.tables.set(skinTemperatureRecords, new Map());
  mockStore.tables.set(sleepSessions, new Map());
  mockStore.tables.set(activitySessions, new Map());
}

vi.mock("@/lib/auth/server", () => ({
  auth: {
    getSession: mockStore.getSessionMock,
  },
}));

vi.mock("@/lib/db/server/repositories", () => ({
  serverUserRepo: {
    getOrCreateUser: vi.fn(async (externalId: string) => {
      mockStore.getOrCreateUserSpy(externalId);
      let user = mockStore.users.get(externalId);
      if (!user) {
        user = { id: `db-uuid-${externalId}`, externalId };
        mockStore.users.set(externalId, user);
      }
      return user;
    }),
  },
}));

vi.mock("@/lib/db/server/drizzle", () => ({
  getServerDb: vi.fn(() => ({
    select: () => ({
      from: () => ({
        where: () => {
          const p = Object.assign(Promise.resolve([] as unknown[]), {
            limit: async () => [] as unknown[],
          });
          return p;
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: (values: StoredRow) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            mockStore.dbInsertSpy(table, values);
            let map = mockStore.tables.get(table);
            if (!map) {
              map = new Map();
              mockStore.tables.set(table, map);
            }
            if (map.has(values.id)) return [];
            map.set(values.id, { ...values });
            return [{ id: values.id }];
          },
        }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: () => ({
          returning: async () => [],
        }),
      }),
    }),
  })),
}));

import { POST } from "@/app/api/sync/route";

function createNextRequest(body: unknown): NextRequest {
  const url = new URL("http://localhost:3000/api/sync");
  return {
    method: "POST",
    headers: new Headers(),
    nextUrl: url,
    url: url.toString(),
    json: async () => body,
  } as unknown as NextRequest;
}

describe("P0 Phase 3B Server-Side Simulator Rejection (/api/sync)", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    resetDb();
    process.env = {
      ...originalEnv,
      NEXT_PUBLIC_CLOUD_SYNC_ENABLED: "true",
      DATABASE_URL: "postgresql://mock:mock@localhost:5432/avera",
    };
    mockStore.getSessionMock.mockResolvedValue({
      data: {
        session: { id: "sess-1", expiresAt: new Date(Date.now() + 60_000) },
        user: { id: "real-user-1" },
      },
      error: null,
    });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("11-16 & 18. rejects simulator uploads across ALL 7 sync entity types without creating a user row or DB record", async () => {
    const ts = 1796644800000;
    const simIds = {
      hr: "aaaa0000-0000-4000-8000-000000000001",
      hrMixedCase: "aaaa0000-0000-4000-8000-000000000002",
      pi: "aaaa0000-0000-4000-8000-000000000003",
      spo2: "aaaa0000-0000-4000-8000-000000000004",
      temp: "aaaa0000-0000-4000-8000-000000000005",
      summaryFlag: "aaaa0000-0000-4000-8000-000000000006",
      summaryDevice: "aaaa0000-0000-4000-8000-000000000007",
      sleep: "aaaa0000-0000-4000-8000-000000000008",
      activity: "aaaa0000-0000-4000-8000-000000000009",
    };

    const res = await POST(
      createNextRequest({
        deviceId: "AVERA-ARM-01",
        entities: [
          {
            type: "heart_rate",
            localVersion: 1,
            data: { id: simIds.hr, deviceId: "AVERA-ARM-01", timestamp: ts, bpm: 75, source: "simulator" },
          },
          {
            type: "heart_rate",
            localVersion: 1,
            data: { id: simIds.hrMixedCase, deviceId: "AVERA-ARM-01", timestamp: ts, bpm: 76, source: " SiMuLaToR " },
          },
          {
            type: "pulse_interval",
            localVersion: 1,
            data: { id: simIds.pi, deviceId: "AVERA-ARM-01", timestamp: ts, intervalMs: 810, source: "simulator" },
          },
          {
            type: "spo2",
            localVersion: 1,
            data: { id: simIds.spo2, deviceId: "AVERA-ARM-01", timestamp: ts, percent: 98, isEstimate: true, source: "simulator" },
          },
          {
            type: "skin_temperature",
            localVersion: 1,
            data: { id: simIds.temp, deviceId: "AVERA-ARM-01", timestamp: ts, celsius: 33.4, source: "simulator" },
          },
          {
            type: "daily_summary",
            localVersion: 1,
            data: {
              id: simIds.summaryFlag,
              deviceId: "AVERA-ARM-01",
              date: "2026-12-07",
              restingHr: 55,
              isSimulated: true,
              algorithmVersion: "1.0.0",
              generatedAt: ts,
            },
          },
          {
            type: "daily_summary",
            localVersion: 1,
            data: {
              id: simIds.summaryDevice,
              deviceId: "sim-aevra-001",
              date: "2026-12-07",
              restingHr: 55,
              algorithmVersion: "1.0.0",
              generatedAt: ts,
            },
          },
          {
            type: "sleep_session",
            localVersion: 1,
            data: {
              id: simIds.sleep,
              deviceId: "AVERA-ARM-01",
              source: "simulator",
              startMs: ts - 25200_000,
              endMs: ts,
              durationMinutes: 400,
              awakeMinutes: 20,
              lightMinutes: 200,
              deepMinutes: 100,
              remMinutes: 100,
              stages: [],
            },
          },
          {
            type: "activity_session",
            localVersion: 1,
            data: {
              id: simIds.activity,
              deviceId: "AVERA-ARM-01",
              source: "simulator",
              type: "run",
              startMs: ts,
              endMs: ts + 1800_000,
              durationMinutes: 30,
              strain: 11.2,
              hrZones: [],
            },
          },
        ],
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.accepted).toEqual([]);
    expect(body.rejected).toHaveLength(9);
    for (const rej of body.rejected) {
      expect(rej.reason).toBe(SIMULATOR_REJECT_REASON);
    }

    // Requirement 3.2: NO users row created & NO database inserts triggered as side effect
    expect(mockStore.getOrCreateUserSpy).not.toHaveBeenCalled();
    expect(mockStore.dbInsertSpy).not.toHaveBeenCalled();
    expect(mockStore.users.size).toBe(0);
  });

  it("17 & 19. processes mixed batches (shared AVERA-ARM-01 BLE + USB Serial + simulator + missing source), preserving valid BLE rows", async () => {
    const ts = 1796644800000;
    const simId = "bbbb0000-0000-4000-8000-000000000001";
    const bleId = "bbbb0000-0000-4000-8000-000000000002";
    const bleTempEstId = "bbbb0000-0000-4000-8000-000000000003";
    const usbId = "bbbb0000-0000-4000-8000-000000000004";
    const missingSourceId = "bbbb0000-0000-4000-8000-000000000005";

    const res = await POST(
      createNextRequest({
        deviceId: "AVERA-ARM-01",
        entities: [
          {
            type: "heart_rate",
            localVersion: 1,
            data: {
              id: simId,
              deviceId: "AVERA-ARM-01",
              timestamp: ts,
              bpm: 145,
              source: "simulator",
            },
          },
          {
            type: "heart_rate",
            localVersion: 1,
            data: {
              id: bleId,
              deviceId: "AVERA-ARM-01",
              timestamp: ts + 1000,
              bpm: 64,
              source: "ble",
            },
          },
          {
            type: "skin_temperature",
            localVersion: 1,
            data: {
              id: bleTempEstId,
              deviceId: "AVERA-ARM-01",
              timestamp: ts + 1000,
              celsius: 33.4,
              isEstimate: true, // Clinical estimate flag must NOT trigger simulator rejection
              source: "ble",
            },
          },
          {
            type: "pulse_interval",
            localVersion: 1,
            data: {
              id: usbId,
              deviceId: "AVERA-ARM-01",
              timestamp: ts + 2000,
              intervalMs: 937,
              source: "usb_serial",
            },
          },
          {
            type: "heart_rate",
            localVersion: 1,
            data: {
              id: missingSourceId,
              deviceId: "AVERA-ARM-01",
              timestamp: ts + 3000,
              bpm: 70,
            },
          },
        ],
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.accepted).toEqual([bleId, bleTempEstId, usbId]);
    expect(body.rejected).toEqual([
      { entityId: simId, reason: SIMULATOR_REJECT_REASON },
      { entityId: missingSourceId, reason: expect.stringContaining("source") },
    ]);

    expect(mockStore.tables.get(heartRateRecords)!.has(simId)).toBe(false);
    expect(mockStore.tables.get(heartRateRecords)!.get(bleId)?.source).toBe("ble");
    expect(mockStore.tables.get(skinTemperatureRecords)!.has(bleTempEstId)).toBe(true);
    expect(mockStore.tables.get(pulseIntervalRecords)!.has(usbId)).toBe(true);
  });

  it("rejects batch envelope spoofed with simulator flags without persisting enclosed records", async () => {
    const res = await POST(
      createNextRequest({
        deviceId: "AVERA-ARM-01",
        isSimulated: true,
        entities: [
          {
            type: "heart_rate",
            localVersion: 1,
            data: {
              id: "cccc0000-0000-4000-8000-000000000001",
              deviceId: "AVERA-ARM-01",
              timestamp: 1796644800000,
              bpm: 70,
              source: "ble",
            },
          },
        ],
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.accepted).toEqual([]);
    expect(body.rejected).toEqual([
      {
        entityId: "cccc0000-0000-4000-8000-000000000001",
        reason: SIMULATOR_REJECT_REASON,
      },
    ]);
    expect(mockStore.getOrCreateUserSpy).not.toHaveBeenCalled();
  });
});
