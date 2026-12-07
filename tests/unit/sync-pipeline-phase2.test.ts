import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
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
import {
  parseSyncEntityPayload,
  serializeSyncEntityPayload,
  parseCanonicalTimestampMs,
} from "@/lib/contracts/sync";

interface StoredRow {
  id: string;
  userId: string;
  [key: string]: unknown;
}

const SQL_TO_JS_COL: Record<string, string> = {
  id: "id",
  user_id: "userId",
  device_id: "deviceId",
  date: "date",
  local_version: "localVersion",
  generated_at: "generatedAt",
  recorded_at: "recordedAt",
  synced_at: "syncedAt",
};

function toComparable(v: unknown): string | number {
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return v;
  return String(v ?? "");
}

function evalDrizzleExpr(expr: unknown, row: StoredRow): boolean {
  if (!expr || typeof expr !== "object") return true;
  const node = expr as { queryChunks?: unknown[] };
  if (!Array.isArray(node.queryChunks)) return true;

  // Detect logical separator (" and " vs " or ") across nested queryChunks
  let logicalOp: "and" | "or" | null = null;
  for (const chunk of node.queryChunks) {
    const strChunk = chunk as { value?: unknown };
    if (strChunk && typeof strChunk === "object" && Array.isArray(strChunk.value)) {
      const joined = strChunk.value.join("").toLowerCase();
      if (joined.includes(" or ")) logicalOp = "or";
      else if (joined.includes(" and ")) logicalOp = "and";
    }
  }

  // Extract nested sub-expressions cleanly (ignore wrapper parens / raw SQL tokens)
  const subExprs = node.queryChunks.filter(
    (c) => c && typeof c === "object" && "queryChunks" in (c as object)
  );
  if (logicalOp === "or") {
    return subExprs.some((sub) => evalDrizzleExpr(sub, row));
  }
  if (logicalOp === "and" || (subExprs.length > 0 && !node.queryChunks.some((c) => c && typeof c === "object" && "name" in (c as object)))) {
    return subExprs.every((sub) => evalDrizzleExpr(sub, row));
  }

  // Leaf binary predicate: <Column> <operator StringChunk> <Param/value>
  let colSqlName: string | null = null;
  let op: "=" | "<" | "<=" | ">" | ">=" | null = null;
  let targetVal: unknown = undefined;

  for (const chunk of node.queryChunks) {
    if (!chunk || typeof chunk !== "object") continue;
    const obj = chunk as { name?: unknown; value?: unknown; encoder?: unknown };
    if (typeof obj.name === "string") {
      colSqlName = obj.name;
    } else if (Array.isArray(obj.value)) {
      const token = obj.value.join("").trim();
      if (token === "=") op = "=";
      else if (token === "<") op = "<";
      else if (token === "<=") op = "<=";
      else if (token === ">") op = ">";
      else if (token === ">=") op = ">=";
    } else if ("value" in obj && colSqlName && op) {
      targetVal = obj.value;
    }
  }

  if (!colSqlName || !op) return true;
  const jsKey = SQL_TO_JS_COL[colSqlName] ?? colSqlName;
  const rowVal = toComparable(row[jsKey]);
  const rhs = toComparable(targetVal);

  if (op === "=") return rowVal === rhs;
  if (op === "<") return rowVal < rhs;
  if (op === "<=") return rowVal <= rhs;
  if (op === ">") return rowVal > rhs;
  if (op === ">=") return rowVal >= rhs;
  return true;
}

const mockStore = vi.hoisted(() => ({
  users: new Map<string, { id: string; externalId: string }>(),
  tables: new Map<unknown, Map<string, StoredRow>>(),
  getSessionMock: vi.fn(),
  dbErrorOnNextOp: null as Error | null,
}));

function resetDb() {
  mockStore.users.clear();
  mockStore.tables.clear();
  mockStore.dbErrorOnNextOp = null;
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
      if (mockStore.dbErrorOnNextOp) {
        const err = mockStore.dbErrorOnNextOp;
        mockStore.dbErrorOnNextOp = null;
        throw err;
      }
      let user = mockStore.users.get(externalId);
      if (!user) {
        user = { id: `user-uuid-${externalId}`, externalId };
        mockStore.users.set(externalId, user);
      }
      return user;
    }),
  },
}));

vi.mock("@/lib/db/server/drizzle", () => ({
  getServerDb: vi.fn(() => ({
    select: (fields?: Record<string, unknown>) => ({
      from: (table: unknown) => ({
        where: (whereClause: unknown) => {
          if (mockStore.dbErrorOnNextOp) {
            const err = mockStore.dbErrorOnNextOp;
            mockStore.dbErrorOnNextOp = null;
            return Promise.reject(err);
          }
          const map = mockStore.tables.get(table) ?? new Map<string, StoredRow>();
          const matched = Array.from(map.values()).filter((row) =>
            evalDrizzleExpr(whereClause, row)
          );
          const execute = () => {
            if (!fields) return matched.map((r) => ({ ...r }));
            return matched.map((row) => {
              const projected: Record<string, unknown> = {};
              for (const k of Object.keys(fields)) projected[k] = row[k];
              return projected;
            });
          };
          const promise = Promise.resolve(execute()) as Promise<Record<string, unknown>[]> & {
            limit: (n: number) => Promise<Record<string, unknown>[]>;
          };
          promise.limit = async (n: number) => execute().slice(0, n);
          return promise;
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: (values: StoredRow) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            if (mockStore.dbErrorOnNextOp) {
              const err = mockStore.dbErrorOnNextOp;
              mockStore.dbErrorOnNextOp = null;
              throw err;
            }
            let map = mockStore.tables.get(table);
            if (!map) {
              map = new Map();
              mockStore.tables.set(table, map);
            }
            if (map.has(values.id)) {
              return [];
            }
            if (table === dailySummaries) {
              for (const row of map.values()) {
                if (
                  row.userId === values.userId &&
                  row.deviceId === values.deviceId &&
                  row.date === values.date
                ) {
                  return [];
                }
              }
            }
            map.set(values.id, { ...values });
            return [{ id: values.id }];
          },
        }),
      }),
    }),
    update: (table: unknown) => ({
      set: (patch: Record<string, unknown>) => ({
        where: (whereClause: unknown) => ({
          returning: async () => {
            if (mockStore.dbErrorOnNextOp) {
              const err = mockStore.dbErrorOnNextOp;
              mockStore.dbErrorOnNextOp = null;
              throw err;
            }
            const map = mockStore.tables.get(table) ?? new Map<string, StoredRow>();
            const updated: { id: string }[] = [];
            for (const [key, row] of map.entries()) {
              if (evalDrizzleExpr(whereClause, row)) {
                const nextRow = { ...row, ...patch };
                map.set(key, nextRow);
                updated.push({ id: row.id });
              }
            }
            return updated;
          },
        }),
      }),
    }),
  })),
}));

import { GET, POST } from "@/app/api/sync/route";

function createNextRequest(options: {
  method?: string;
  url?: string;
  body?: unknown;
} = {}): NextRequest {
  const url = new URL(options.url ?? "http://localhost:3000/api/sync");
  return {
    method: options.method ?? "GET",
    headers: new Headers(),
    nextUrl: url,
    url: url.toString(),
    json: async () => options.body,
  } as unknown as NextRequest;
}

describe("P0 Phase 2: Canonical Sync Contract, End-to-End Entity Sync, and Migration Integrity", () => {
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
        user: { id: "alice-ext" },
      },
      error: null,
    });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("persists all 7 entity types (including spo2) accurately with original timestamps and null optional fields", async () => {
    const tsHr = 1731175000123;
    const tsPi = 1731175001456;
    const tsSpO2 = 1731175002789;
    const tsTemp = 1731175003999;
    const sleepStart = 1731139200000;
    const sleepEnd = 1731168000000;
    const actStart = 1731182400000;
    const actEnd = 1731186000000;
    const genAt = 1731190000555;

    const hrId = "11111111-1111-4111-8111-111111111111";
    const piId = "22222222-2222-4222-8222-222222222222";
    const spo2Id = "33333333-3333-4333-8333-333333333333";
    const tempId = "44444444-4444-4444-8444-444444444444";
    const sleepId = "55555555-5555-4555-8555-555555555555";
    const actId = "66666666-6666-4666-8666-666666666666";
    const summaryId = "77777777-7777-4777-8777-777777777777";

    const res = await POST(
      createNextRequest({
        method: "POST",
        body: {
          deviceId: "AVERA-V2-1AD8",
          entities: [
            {
              type: "heart_rate",
              localVersion: 1,
              data: {
                id: hrId,
                deviceId: "AVERA-V2-1AD8",
                timestamp: tsHr,
                bpm: 64,
                source: "ble",
              },
            },
            {
              type: "pulse_interval",
              localVersion: 1,
              data: {
                id: piId,
                deviceId: "AVERA-V2-1AD8",
                timestamp: tsPi,
                intervalMs: 937,
                source: "ble",
              },
            },
            {
              type: "spo2",
              localVersion: 1,
              data: {
                id: spo2Id,
                deviceId: "AVERA-V2-1AD8",
                timestamp: tsSpO2,
                percent: 97.5,
                unit: "%",
                isEstimate: true,
                source: "ble",
              },
            },
            {
              type: "skin_temperature",
              localVersion: 1,
              data: {
                id: tempId,
                deviceId: "AVERA-V2-1AD8",
                timestamp: tsTemp,
                celsius: 32.8,
                unit: "celsius",
                isEstimate: true,
                source: "ble",
                algorithmVersion: "2.0.1",
              },
            },
            {
              type: "sleep_session",
              localVersion: 1,
              data: {
                id: sleepId,
                deviceId: "AVERA-V2-1AD8",
                source: "ble",
                startMs: sleepStart,
                endMs: sleepEnd,
                durationMinutes: 465,
                inBedMinutes: 480,
                awakeMinutes: 15,
                lightMinutes: 255,
                deepMinutes: 110,
                remMinutes: 100,
                cycles: 5,
                stages: [
                  { startMs: sleepStart, durationMs: 30000, stage: "light", confidence: 0.9 },
                ],
                avgHrDuringSleep: null,
                avgHrvDuringSleep: null,
                respiratoryDisturbanceIndex: null,
                isEstimate: true,
                algorithmVersion: "1.0.0",
              },
            },
            {
              type: "activity_session",
              localVersion: 1,
              data: {
                id: actId,
                deviceId: "AVERA-V2-1AD8",
                source: "usb_serial",
                type: "run",
                startMs: actStart,
                endMs: actEnd,
                durationMinutes: 60,
                strain: 14.2,
                avgHr: 152,
                maxHr: 178,
                hrZones: [{ zone: 4, durationMinutes: 22, minBpm: 150, maxBpm: 169 }],
                kilojoules: 2150.5,
                algorithmVersion: "1.0.0",
              },
            },
            {
              type: "daily_summary",
              localVersion: 1,
              data: {
                id: summaryId,
                deviceId: "AVERA-V2-1AD8",
                date: "2024-11-09",
                recoveryScore: null,
                strain: null,
                activityIndex: null,
                stepCount: null,
                activeMinutes: null,
                restingHr: null,
                overnightHrv: null,
                overnightPrvRmssd: null,
                sleepDurationMinutes: null,
                avgSpO2: null,
                avgTemperatureDeviation: null,
                avgSkinTempCelsius: 32.8,
                avgRespiratoryRate: null,
                algorithmVersion: "1.0.0",
                generatedAt: genAt,
              },
            },
          ],
        },
      })
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.rejected).toEqual([]);
    expect(json.conflicts).toEqual([]);
    expect(json.accepted).toEqual([hrId, piId, spo2Id, tempId, sleepId, actId, summaryId]);

    const hrRow = mockStore.tables.get(heartRateRecords)!.get(hrId)!;
    expect((hrRow.recordedAt as Date).getTime()).toBe(tsHr);
    expect(hrRow.confidence).toBeNull();
    expect(hrRow.quality).toBeNull();

    const piRow = mockStore.tables.get(pulseIntervalRecords)!.get(piId)!;
    expect((piRow.recordedAt as Date).getTime()).toBe(tsPi);
    expect(piRow.rrIntervalMs).toBeNull();

    const spo2Row = mockStore.tables.get(spo2Records)!.get(spo2Id)!;
    expect(spo2Row.percent).toBe(97.5);
    expect((spo2Row.recordedAt as Date).getTime()).toBe(tsSpO2);
    expect(spo2Row.deviceId).toBe("AVERA-V2-1AD8");

    const tempRow = mockStore.tables.get(skinTemperatureRecords)!.get(tempId)!;
    expect(tempRow.celsius).toBe(32.8);
    expect(tempRow.algorithmVersion).toBe("2.0.1");
    expect((tempRow.recordedAt as Date).getTime()).toBe(tsTemp);

    const sleepRow = mockStore.tables.get(sleepSessions)!.get(sleepId)!;
    expect((sleepRow.startAt as Date).getTime()).toBe(sleepStart);
    expect((sleepRow.endAt as Date).getTime()).toBe(sleepEnd);
    expect(sleepRow.inBedMinutes).toBe(480);
    expect(sleepRow.avgHrDuringSleep).toBeNull();

    const actRow = mockStore.tables.get(activitySessions)!.get(actId)!;
    expect((actRow.startAt as Date).getTime()).toBe(actStart);
    expect((actRow.endAt as Date).getTime()).toBe(actEnd);
    expect(actRow.kilojoules).toBe(2150.5);

    const summaryRow = mockStore.tables.get(dailySummaries)!.get(summaryId)!;
    expect((summaryRow.generatedAt as Date).getTime()).toBe(genAt);
    expect(summaryRow.recoveryScore).toBeNull();
    expect(summaryRow.avgSpO2).toBeNull();
    expect(summaryRow.avgSkinTempCelsius).toBe(32.8);
  });

  it("rejects missing/malformed timestamps, bad units, NaN/Infinity, out-of-range bounds, and unsupported local types while accepting valid siblings", async () => {
    const validHrId = "aaaaaaaa-0000-4000-8000-000000000001";
    const badMissingTsId = "aaaaaaaa-0000-4000-8000-000000000002";
    const badTextTsId = "aaaaaaaa-0000-4000-8000-000000000003";
    const badTempUnitId = "aaaaaaaa-0000-4000-8000-000000000004";
    const badNaNId = "aaaaaaaa-0000-4000-8000-000000000005";
    const badSpo2RangeId = "aaaaaaaa-0000-4000-8000-000000000006";
    const badSleepRangeId = "aaaaaaaa-0000-4000-8000-000000000007";
    const badSummaryDateId = "aaaaaaaa-0000-4000-8000-000000000008";
    const badImuLocalId = "aaaaaaaa-0000-4000-8000-000000000009";
    const badRolloverIsoId = "aaaaaaaa-0000-4000-8000-000000000010";

    const res = await POST(
      createNextRequest({
        method: "POST",
        body: {
          deviceId: "AVERA-V2-1AD8",
          entities: [
            {
              type: "heart_rate",
              localVersion: 1,
              data: { id: validHrId, bpm: 71, timestamp: 1731175000000, source: "ble" },
            },
            {
              type: "heart_rate",
              localVersion: 1,
              data: { id: badMissingTsId, bpm: 71, source: "ble" },
            },
            {
              type: "heart_rate",
              localVersion: 1,
              data: { id: badTextTsId, bpm: 71, timestamp: "not-a-timestamp", source: "ble" },
            },
            {
              type: "skin_temperature",
              localVersion: 1,
              data: {
                id: badTempUnitId,
                celsius: 36.5,
                unit: "fahrenheit",
                timestamp: 1731175000000,
                source: "ble",
              },
            },
            {
              type: "heart_rate",
              localVersion: 1,
              data: { id: badNaNId, bpm: Number.NaN, timestamp: 1731175000000, source: "ble" },
            },
            {
              type: "spo2",
              localVersion: 1,
              data: { id: badSpo2RangeId, percent: 45, timestamp: 1731175000000, source: "ble" },
            },
            {
              type: "sleep_session",
              localVersion: 1,
              data: {
                id: badSleepRangeId,
                source: "ble",
                startMs: 1731175005000,
                endMs: 1731175000000,
                durationMinutes: 10,
                awakeMinutes: 0,
                lightMinutes: 10,
                deepMinutes: 0,
                remMinutes: 0,
                stages: [],
              },
            },
            {
              type: "daily_summary",
              localVersion: 1,
              data: {
                id: badSummaryDateId,
                date: "2026-02-30",
                algorithmVersion: "1.0.0",
                generatedAt: 1731175000000,
              },
            },
            {
              type: "imu_sample",
              localVersion: 1,
              data: { id: badImuLocalId, accelX: 0, accelY: 0, accelZ: 1, timestamp: 1731175000000 },
            },
            {
              type: "heart_rate",
              localVersion: 1,
              data: {
                id: badRolloverIsoId,
                bpm: 71,
                recordedAt: "2026-02-30T10:00:00Z",
                source: "ble",
              },
            },
          ],
        },
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.accepted).toEqual([validHrId]);
    expect(body.rejected).toHaveLength(9);

    const rejectedIds = body.rejected.map((r: { entityId: string }) => r.entityId);
    expect(rejectedIds).toEqual([
      badMissingTsId,
      badTextTsId,
      badTempUnitId,
      badNaNId,
      badSpo2RangeId,
      badSleepRangeId,
      badSummaryDateId,
      badImuLocalId,
      badRolloverIsoId,
    ]);
    expect(mockStore.tables.get(heartRateRecords)!.size).toBe(1);
    expect(mockStore.tables.get(skinTemperatureRecords)!.size).toBe(0);
    expect(mockStore.tables.get(spo2Records)!.size).toBe(0);
    expect(mockStore.tables.get(dailySummaries)!.size).toBe(0);
  });

  it("enforces daily_summary atomic version/timestamp ordering, prevents stale overwrites, and keeps per-user device isolation", async () => {
    const idV1 = "bbbbbbbb-0000-4000-8000-000000000001";
    const idRecomputed = "bbbbbbbb-0000-4000-8000-000000000002";

    const r1 = await POST(
      createNextRequest({
        method: "POST",
        body: {
          deviceId: "AVERA-V2-SHARED",
          entities: [
            {
              type: "daily_summary",
              localVersion: 1,
              data: {
                id: idV1,
                deviceId: "AVERA-V2-SHARED",
                date: "2026-12-07",
                restingHr: 58,
                stepCount: 1200,
                algorithmVersion: "1.0.0",
                generatedAt: 1796637600000,
              },
            },
          ],
        },
      })
    );
    expect((await r1.json()).accepted).toEqual([idV1]);

    // 2. Newer update v2 (14:00 PM) with same (user, device, date) updates the row in place without duplicating
    const r2 = await POST(
      createNextRequest({
        method: "POST",
        body: {
          deviceId: "AVERA-V2-SHARED",
          entities: [
            {
              type: "daily_summary",
              localVersion: 2,
              data: {
                id: idRecomputed,
                deviceId: "AVERA-V2-SHARED",
                date: "2026-12-07",
                restingHr: 55,
                stepCount: 5400,
                avgSpO2: 98.2,
                algorithmVersion: "1.0.0",
                generatedAt: 1796652000000,
              },
            },
          ],
        },
      })
    );
    const j2 = await r2.json();
    expect(j2.accepted).toEqual([idRecomputed]);
    expect(mockStore.tables.get(dailySummaries)!.size).toBe(1);
    const aliceSummary = mockStore.tables.get(dailySummaries)!.get(idV1)!;
    expect(aliceSummary.restingHr).toBe(55);
    expect(aliceSummary.stepCount).toBe(5400);
    expect(aliceSummary.localVersion).toBe(2);

    // 3. Stale upload v1 must NOT overwrite v2 and must be reported in conflicts[]
    const r3 = await POST(
      createNextRequest({
        method: "POST",
        body: {
          deviceId: "AVERA-V2-SHARED",
          entities: [
            {
              type: "daily_summary",
              localVersion: 1,
              data: {
                id: idV1,
                deviceId: "AVERA-V2-SHARED",
                date: "2026-12-07",
                restingHr: 79,
                stepCount: 100,
                algorithmVersion: "1.0.0",
                generatedAt: 1796637600000,
              },
            },
          ],
        },
      })
    );
    const j3 = await r3.json();
    expect(j3.accepted).toEqual([]);
    expect(j3.conflicts).toHaveLength(1);
    expect(j3.conflicts[0].entityId).toBe(idV1);
    expect(j3.conflicts[0].serverVersion.localVersion).toBe(2);
    expect(mockStore.tables.get(dailySummaries)!.get(idV1)!.stepCount).toBe(5400);

    // 4. Different user (Bob) with IDENTICAL deviceId + date maintains a separate summary row
    mockStore.getSessionMock.mockResolvedValue({
      data: {
        session: { id: "sess-bob", expiresAt: new Date(Date.now() + 60_000) },
        user: { id: "bob-ext" },
      },
      error: null,
    });

    const bobId = "bbbbbbbb-0000-4000-8000-000000000099";
    const rBob = await POST(
      createNextRequest({
        method: "POST",
        body: {
          deviceId: "AVERA-V2-SHARED",
          entities: [
            {
              type: "daily_summary",
              localVersion: 1,
              data: {
                id: bobId,
                deviceId: "AVERA-V2-SHARED",
                date: "2026-12-07",
                restingHr: 62,
                algorithmVersion: "1.0.0",
                generatedAt: 1796640000000,
              },
            },
          ],
        },
      })
    );
    expect((await rBob.json()).accepted).toEqual([bobId]);
    expect(mockStore.tables.get(dailySummaries)!.size).toBe(2);

    // 5. Bob attempting to steal Alice's primary-key summary UUID is rejected without touching Alice's data
    const rHijack = await POST(
      createNextRequest({
        method: "POST",
        body: {
          deviceId: "AVERA-V2-SHARED",
          entities: [
            {
              type: "daily_summary",
              localVersion: 99,
              data: {
                id: idV1,
                deviceId: "AVERA-V2-SHARED",
                date: "2026-12-08",
                restingHr: 99,
                algorithmVersion: "1.0.0",
                generatedAt: 1796660000000,
              },
            },
          ],
        },
      })
    );
    expect((await rHijack.json()).rejected).toEqual([
      { entityId: idV1, reason: "Forbidden: entity ownership conflict" },
    ]);
    expect(mockStore.tables.get(dailySummaries)!.get(idV1)!.restingHr).toBe(55);
  });

  it("surfaces transient database timeouts as HTTP 503 rather than returning 200 rejected[]", async () => {
    mockStore.dbErrorOnNextOp = new Error("Connection timeout while acquiring client");
    const hrId = "cccccccc-0000-4000-8000-000000000001";

    const res = await POST(
      createNextRequest({
        method: "POST",
        body: {
          deviceId: "AVERA-V2-1AD8",
          entities: [
            {
              type: "heart_rate",
              localVersion: 1,
              data: { id: hrId, bpm: 68, timestamp: 1731175000000, source: "ble" },
            },
          ],
        },
      })
    );

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe("Service temporarily unavailable");
    expect(body.rejected).toBeUndefined();

    mockStore.dbErrorOnNextOp = new Error("fetch failed: socket ETIMEDOUT");
    const getRes = await GET(createNextRequest());
    expect(getRes.status).toBe(503);
  });

  it("canonical contract parser handles valid ISO datetimes and serialize helper normalizes temperature alias", () => {
    expect(parseCanonicalTimestampMs("2026-12-07T08:15:30.250Z")).toBe(
      Date.parse("2026-12-07T08:15:30.250Z")
    );
    expect(parseCanonicalTimestampMs("2026-02-30T08:15:30Z")).toBeNull();
    expect(parseCanonicalTimestampMs("2026-12-07")).toBeNull();

    const serialized = serializeSyncEntityPayload(
      "temperature",
      {
        id: "dddddddd-0000-4000-8000-000000000001",
        timestamp: 1731175000000,
        deviceId: "AVERA-V2-1AD8",
        source: "ble",
        celsius: 33.4,
      },
      "AVERA-FALLBACK"
    );
    expect(serialized.ok).toBe(true);
    if (serialized.ok) {
      expect(serialized.type).toBe("skin_temperature");
      expect(serialized.data.unit).toBe("celsius");
      expect(serialized.data.deviceId).toBe("AVERA-V2-1AD8");
    }

    const legacyCheck = parseSyncEntityPayload(
      {
        type: "heart_rate",
        data: {
          id: "dddddddd-0000-4000-8000-000000000002",
          recordedAt: 1731175000000,
          bpm: 72,
          source: "usb_serial",
        },
      },
      "AVERA-V2-SER"
    );
    expect(legacyCheck.ok).toBe(true);
    if (legacyCheck.ok && legacyCheck.entity.type === "heart_rate") {
      expect(legacyCheck.entity.data.timestamp).toBe(1731175000000);
      expect(legacyCheck.entity.data.deviceId).toBe("AVERA-V2-SER");
    }
  });

  it("keeps Drizzle server schema, journal, and 0002 migration SQL synchronized with non-destructive duplicate guard", () => {
    const root = process.cwd();
    const journal = JSON.parse(
      fs.readFileSync(path.join(root, "drizzle/meta/_journal.json"), "utf8")
    ) as { entries: { idx: number; tag: string }[] };
    expect(journal.entries.map((e) => e.tag)).toContain("0002_vengeful_blue_blade");

    const migrationSql = fs.readFileSync(
      path.join(root, "drizzle/0002_vengeful_blue_blade.sql"),
      "utf8"
    );
    expect(migrationSql).toContain('CREATE TABLE "spo2_records"');
    expect(migrationSql).toContain('CREATE TABLE "skin_temperature_records"');
    expect(migrationSql).toContain('ALTER TABLE "daily_summaries" ADD COLUMN "local_version"');
    expect(migrationSql).toContain('ALTER TABLE "daily_summaries" ADD COLUMN "activity_index"');
    expect(migrationSql).toContain('ALTER TABLE "daily_summaries" ADD COLUMN "overnight_prv_rmssd"');
    expect(migrationSql).toContain('ALTER TABLE "daily_summaries" ADD COLUMN "avg_skin_temp_celsius"');
    expect(migrationSql).toContain('ALTER TABLE "sleep_sessions" ADD COLUMN "in_bed_minutes"');
    expect(migrationSql).toContain('ALTER TABLE "activity_sessions" ADD COLUMN "kilojoules"');
    expect(migrationSql).toContain("HAVING COUNT(*) > 1");
    expect(migrationSql).toContain("RAISE EXCEPTION");
    expect(migrationSql).toContain('CREATE UNIQUE INDEX "summary_user_device_date_idx"');

    const snapshot0002 = JSON.parse(
      fs.readFileSync(path.join(root, "drizzle/meta/0002_snapshot.json"), "utf8")
    ) as { tables: Record<string, unknown> };
    expect(snapshot0002.tables["public.spo2_records"]).toBeDefined();
    expect(snapshot0002.tables["public.skin_temperature_records"]).toBeDefined();
    expect(snapshot0002.tables["public.daily_summaries"]).toBeDefined();
  });
});
