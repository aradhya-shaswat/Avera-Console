import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";
import {
  dailySummaries,
  heartRateRecords,
  pulseIntervalRecords,
  skinTemperatureRecords,
  sleepSessions,
  activitySessions,
} from "@/lib/db/server/schema";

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
  dbSelectSpy: vi.fn(),
  dbInsertSpy: vi.fn(),
}));

function resetInMemoryDb() {
  mockStore.users.clear();
  mockStore.tables.clear();
  mockStore.tables.set(dailySummaries, new Map());
  mockStore.tables.set(heartRateRecords, new Map());
  mockStore.tables.set(pulseIntervalRecords, new Map());
  mockStore.tables.set(skinTemperatureRecords, new Map());
  mockStore.tables.set(sleepSessions, new Map());
  mockStore.tables.set(activitySessions, new Map());
}

function extractEqFilters(expr: unknown, out: Map<string, unknown> = new Map()) {
  if (!expr || typeof expr !== "object") return out;
  const node = expr as {
    queryChunks?: unknown[];
  };
  if (!Array.isArray(node.queryChunks)) return out;

  for (let i = 0; i < node.queryChunks.length; i++) {
    const chunk = node.queryChunks[i] as {
      name?: string;
      value?: unknown;
      queryChunks?: unknown[];
    };
    if (chunk && typeof chunk === "object" && "queryChunks" in chunk) {
      extractEqFilters(chunk, out);
    }
    if (chunk && typeof chunk === "object" && typeof chunk.name === "string") {
      const propName = chunk.name === "user_id" ? "userId" : chunk.name;
      if (propName !== "userId" && propName !== "id") continue;
      for (let j = i + 1; j < node.queryChunks.length; j++) {
        const next = node.queryChunks[j] as { value?: unknown };
        if (next && typeof next === "object" && "value" in next && typeof next.value === "string") {
          out.set(propName, next.value);
          break;
        }
      }
    }
  }
  return out;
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
    select: (fields?: Record<string, unknown>) => ({
      from: (table: unknown) => ({
        where: (whereClause: unknown) => {
          mockStore.dbSelectSpy(table, whereClause);
          const tableMap = mockStore.tables.get(table) ?? new Map<string, StoredRow>();
          const filters = extractEqFilters(whereClause);
          const matched: StoredRow[] = [];
          for (const row of tableMap.values()) {
            let ok = true;
            for (const [k, v] of filters.entries()) {
              if (row[k] !== v) ok = false;
            }
            if (ok) matched.push(row);
          }

          const execute = () => {
            if (!fields) return matched;
            return matched.map((row) => {
              const projected: Record<string, unknown> = {};
              for (const k of Object.keys(fields)) {
                projected[k] = row[k];
              }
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
            mockStore.dbInsertSpy(table, values);
            let tableMap = mockStore.tables.get(table);
            if (!tableMap) {
              tableMap = new Map();
              mockStore.tables.set(table, tableMap);
            }
            if (tableMap.has(values.id)) {
              return [];
            }
            tableMap.set(values.id, { ...values });
            return [{ id: values.id }];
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
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: string;
} = {}): NextRequest {
  const url = new URL(options.url ?? "http://localhost:3000/api/sync");
  const headers = new Headers(options.headers ?? {});
  return {
    method: options.method ?? "GET",
    headers,
    nextUrl: url,
    url: url.toString(),
    json: async () => {
      if (options.rawBody !== undefined) {
        return JSON.parse(options.rawBody);
      }
      return options.body;
    },
  } as unknown as NextRequest;
}

describe("/api/sync Route Authentication & Authorization", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    resetInMemoryDb();
    process.env = {
      ...originalEnv,
      NEXT_PUBLIC_CLOUD_SYNC_ENABLED: "true",
      DATABASE_URL: "postgresql://mock:mock@localhost:5432/avera",
    };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("1. rejects unauthenticated GET and POST requests with 401 and zero DB calls", async () => {
    mockStore.getSessionMock.mockResolvedValue({ data: null, error: null });

    const getRes = await GET(createNextRequest());
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      createNextRequest({
        method: "POST",
        body: {
          deviceId: "AVERA-V2-1ADA",
          entities: [
            {
              type: "heart_rate",
              localVersion: 1,
              data: {
                id: "11111111-1111-4111-8111-111111111111",
                bpm: 72,
                timestamp: 1731175000000,
                source: "ble",
              },
            },
          ],
        },
      })
    );
    expect(postRes.status).toBe(401);
    expect(mockStore.getOrCreateUserSpy).not.toHaveBeenCalled();
    expect(mockStore.dbSelectSpy).not.toHaveBeenCalled();
    expect(mockStore.dbInsertSpy).not.toHaveBeenCalled();
  });

  it("2-6. rejects arbitrary Bearer tokens, victim ID Bearer tokens, invalid JWTs, expired sessions, and malformed Authorization headers", async () => {
    mockStore.getSessionMock.mockResolvedValue({
      data: {
        session: { id: "s1", expiresAt: new Date(Date.now() + 60_000) },
        user: { id: "user-A" },
      },
      error: null,
    });

    for (const authHeader of [
      "Bearer arbitrary-token",
      "Bearer user-B",
      "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLUIifQ.invalid",
      "Basic dXNlcjpwYXNz",
      "Bearer   ",
      "InvalidHeaderFormat",
    ]) {
      const getRes = await GET(createNextRequest({ headers: { authorization: authHeader } }));
      expect(getRes.status).toBe(401);

      const postRes = await POST(
        createNextRequest({
          method: "POST",
          headers: { authorization: authHeader },
          body: { deviceId: "AVERA-V2-1ADA", entities: [] },
        })
      );
      expect(postRes.status).toBe(401);
    }

    mockStore.getSessionMock.mockResolvedValueOnce({
      data: {
        session: { id: "s-exp", expiresAt: new Date(Date.now() - 5000) },
        user: { id: "user-A" },
      },
      error: null,
    });
    const expiredGet = await GET(createNextRequest());
    expect(expiredGet.status).toBe(401);
    expect(mockStore.getOrCreateUserSpy).not.toHaveBeenCalled();
    expect(mockStore.dbInsertSpy).not.toHaveBeenCalled();
  });

  it("7-8. scopes GET strictly to authenticated user and blocks cross-user reads", async () => {
    mockStore.getSessionMock.mockResolvedValue({
      data: {
        session: { id: "s-A", expiresAt: new Date(Date.now() + 60_000) },
        user: { id: "user-A" },
      },
      error: null,
    });

    const summaryIdA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const postRes = await POST(
      createNextRequest({
        method: "POST",
        body: {
          deviceId: "AVERA-V2-A",
          entities: [
            {
              type: "daily_summary",
              localVersion: 1,
              data: {
                id: summaryIdA,
                date: "2026-12-07",
                restingHr: 54,
                algorithmVersion: "1.0.0",
                generatedAt: 1765065600000,
              },
            },
          ],
        },
      })
    );
    expect(postRes.status).toBe(200);
    expect((await postRes.json()).accepted).toEqual([summaryIdA]);

    const crossGet = await GET(
      createNextRequest({ url: "http://localhost:3000/api/sync?userId=user-B" })
    );
    expect(crossGet.status).toBe(403);

    mockStore.getSessionMock.mockResolvedValue({
      data: {
        session: { id: "s-B", expiresAt: new Date(Date.now() + 60_000) },
        user: { id: "user-B" },
      },
      error: null,
    });
    const getB = await GET(createNextRequest());
    expect(getB.status).toBe(200);
    const bodyB = await getB.json();
    expect(bodyB.user.externalId).toBe("user-B");
    expect(bodyB.summaries).toEqual([]);

    mockStore.getSessionMock.mockResolvedValue({
      data: {
        session: { id: "s-A", expiresAt: new Date(Date.now() + 60_000) },
        user: { id: "user-A" },
      },
      error: null,
    });
    const getA = await GET(createNextRequest());
    expect(getA.status).toBe(200);
    const bodyA = await getA.json();
    expect(bodyA.summaries).toHaveLength(1);
    expect(bodyA.summaries[0].id).toBe(summaryIdA);
  });

  it("9-10. rejects cross-user POST and payload ownership overrides with 403", async () => {
    mockStore.getSessionMock.mockResolvedValue({
      data: {
        session: { id: "s-A", expiresAt: new Date(Date.now() + 60_000) },
        user: { id: "user-A" },
      },
      error: null,
    });

    const topLevelSpoof = await POST(
      createNextRequest({
        method: "POST",
        body: {
          userId: "user-B",
          deviceId: "AVERA-V2-A",
          entities: [
            {
              type: "heart_rate",
              localVersion: 1,
              data: {
                id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                bpm: 65,
                timestamp: 1731175000000,
                source: "ble",
              },
            },
          ],
        },
      })
    );
    expect(topLevelSpoof.status).toBe(403);
    expect(mockStore.dbInsertSpy).not.toHaveBeenCalled();

    for (const overrideField of [
      { userId: "user-B" },
      { user_id: "user-B" },
      { externalId: "user-B" },
    ]) {
      const entitySpoof = await POST(
        createNextRequest({
          method: "POST",
          body: {
            deviceId: "AVERA-V2-A",
            entities: [
              {
                type: "heart_rate",
                localVersion: 1,
                data: {
                  id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
                  bpm: 65,
                  timestamp: 1731175000000,
                  source: "ble",
                  ...overrideField,
                },
              },
            ],
          },
        })
      );
      expect(entitySpoof.status).toBe(403);
      expect(mockStore.dbInsertSpy).not.toHaveBeenCalled();
    }
  });

  it("11. rejects cross-user primary-key collision without overwriting victim row", async () => {
    const sharedId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

    mockStore.getSessionMock.mockResolvedValue({
      data: {
        session: { id: "s-A", expiresAt: new Date(Date.now() + 60_000) },
        user: { id: "user-A" },
      },
      error: null,
    });
    const resA = await POST(
      createNextRequest({
        method: "POST",
        body: {
          deviceId: "AVERA-V2-A",
          entities: [
            {
              type: "heart_rate",
              localVersion: 1,
              data: {
                id: sharedId,
                bpm: 58,
                timestamp: 1731175000000,
                source: "ble",
              },
            },
          ],
        },
      })
    );
    expect(resA.status).toBe(200);
    expect((await resA.json()).accepted).toEqual([sharedId]);

    mockStore.getSessionMock.mockResolvedValue({
      data: {
        session: { id: "s-B", expiresAt: new Date(Date.now() + 60_000) },
        user: { id: "user-B" },
      },
      error: null,
    });
    const resB = await POST(
      createNextRequest({
        method: "POST",
        body: {
          deviceId: "AVERA-V2-B",
          entities: [
            {
              type: "heart_rate",
              localVersion: 1,
              data: {
                id: sharedId,
                bpm: 199,
                timestamp: 1731175000000,
                source: "ble",
              },
            },
          ],
        },
      })
    );
    expect(resB.status).toBe(200);
    const jsonB = await resB.json();
    expect(jsonB.accepted).toEqual([]);
    expect(jsonB.rejected).toEqual([
      { entityId: sharedId, reason: "Forbidden: entity ownership conflict" },
    ]);

    const storedRow = mockStore.tables.get(heartRateRecords)?.get(sharedId);
    expect(storedRow?.bpm).toBe(58);
    expect(storedRow?.userId).toBe("db-uuid-user-A");
  });

  it("12. fails closed with 503 when authentication provider is unavailable", async () => {
    mockStore.getSessionMock.mockRejectedValueOnce(new Error("Upstream unreachable"));
    const getRes = await GET(createNextRequest());
    expect(getRes.status).toBe(503);

    mockStore.getSessionMock.mockResolvedValueOnce({
      data: null,
      error: { status: 502, code: "NETWORK_ERROR", message: "Bad Gateway" },
    });
    const postRes = await POST(
      createNextRequest({
        method: "POST",
        body: { deviceId: "AVERA-V2-A", entities: [] },
      })
    );
    expect(postRes.status).toBe(503);
    expect(mockStore.getOrCreateUserSpy).not.toHaveBeenCalled();
    expect(mockStore.dbSelectSpy).not.toHaveBeenCalled();
    expect(mockStore.dbInsertSpy).not.toHaveBeenCalled();
  });
});
