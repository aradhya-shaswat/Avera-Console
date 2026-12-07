import { db } from "./dexie";
import { generateId } from "@/lib/utils";
import type {
  HeartRateRecord,
  PulseIntervalRecord,
  SkinTemperatureRecord,
  AmbientTemperatureRecord,
  SpO2Record,
  ImuSample,
  DailySummary,
} from "@/lib/contracts/measurement";
import type { SleepSession } from "@/lib/contracts/sleep";
import type { ActivitySession } from "@/lib/contracts/activity";
import type { SyncRecord } from "@/lib/contracts/sync";
import { isSimulatorOrigin } from "@/lib/contracts/provenance";

export interface QueryScopeOptions {
  deviceId?: string | null;
  includeSimulator?: boolean;
  simulatorOnly?: boolean;
}

function matchesScope<T extends { deviceId?: string; source?: string; isSimulated?: boolean }>(
  record: T,
  scope: QueryScopeOptions = {}
): boolean {
  const { deviceId, includeSimulator = false, simulatorOnly = false } = scope;
  const isSim = isSimulatorOrigin(record);
  if (simulatorOnly && !isSim) return false;
  if (!includeSimulator && isSim) return false;
  if (deviceId && record.deviceId !== deviceId) return false;
  return true;
}

async function enqueueEntitySync(
  entityType: SyncRecord["entityType"],
  entityId: string
): Promise<void> {
  if (!db.syncQueue || typeof indexedDB === "undefined") return;
  const now = Date.now();
  const existing = await db.syncQueue
    .where("entityId")
    .equals(entityId)
    .toArray();
  const maxVersion = existing.reduce((max, r) => Math.max(max, r.localVersion), 0);
  const pendingRow = existing.find((r) => r.status === "pending");
  if (pendingRow) {
    await db.syncQueue.update(pendingRow.id, {
      localVersion: maxVersion + 1,
      createdAt: now,
      errorMessage: null,
    });
    return;
  }
  const lastRecord = existing[existing.length - 1];
  await db.syncQueue.put({
    id: generateId(),
    entityType,
    entityId,
    direction: "upload",
    status: "pending",
    localVersion: maxVersion + 1,
    remoteVersion: lastRecord?.remoteVersion ?? null,
    createdAt: now,
    syncedAt: null,
    errorMessage: null,
  });
}

export const heartRateRepo = {
  async add(record: HeartRateRecord): Promise<void> {
    await db.heartRate.put(record);
  },

  async addBatch(records: HeartRateRecord[]): Promise<void> {
    await db.heartRate.bulkPut(records);
  },

  async queryRange(
    startMs: number,
    endMs: number,
    scope: QueryScopeOptions = {}
  ): Promise<HeartRateRecord[]> {
    const rows = await db.heartRate
      .where("timestamp")
      .between(startMs, endMs, true, true)
      .and((r) => matchesScope(r, scope))
      .toArray();
    return rows.sort((a, b) => a.timestamp - b.timestamp);
  },

  async queryLast(n: number, scope: QueryScopeOptions = {}): Promise<HeartRateRecord[]> {
    return db.heartRate
      .orderBy("timestamp")
      .reverse()
      .filter((r) => matchesScope(r, scope))
      .limit(n)
      .toArray();
  },

  async queryToday(scope: QueryScopeOptions = {}): Promise<HeartRateRecord[]> {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return this.queryRange(start.getTime(), Date.now(), scope);
  },
};

export const pulseIntervalRepo = {
  async add(record: PulseIntervalRecord): Promise<void> {
    await db.pulseIntervals.put(record);
  },

  async queryRange(
    startMs: number,
    endMs: number,
    scope: QueryScopeOptions = {}
  ): Promise<PulseIntervalRecord[]> {
    const rows = await db.pulseIntervals
      .where("timestamp")
      .between(startMs, endMs, true, true)
      .and((r) => matchesScope(r, scope))
      .toArray();
    return rows.sort((a, b) => a.timestamp - b.timestamp);
  },

  async queryOvernightForDate(
    dateMs: number,
    scope: QueryScopeOptions = {}
  ): Promise<PulseIntervalRecord[]> {
    const sleepStart = dateMs - 9 * 3600000;
    const sleepEnd = dateMs;
    return this.queryRange(sleepStart, sleepEnd, scope);
  },
};

export const skinTemperatureRepo = {
  async add(record: SkinTemperatureRecord): Promise<void> {
    await db.temperature.put(record);
  },

  async queryRange(
    startMs: number,
    endMs: number,
    scope: QueryScopeOptions = {}
  ): Promise<SkinTemperatureRecord[]> {
    const rows = await db.temperature
      .where("timestamp")
      .between(startMs, endMs, true, true)
      .and((r) => matchesScope(r, scope))
      .toArray();
    return rows.sort((a, b) => a.timestamp - b.timestamp);
  },

  async queryLast(
    n: number,
    scope: QueryScopeOptions = {}
  ): Promise<SkinTemperatureRecord[]> {
    return db.temperature
      .orderBy("timestamp")
      .reverse()
      .filter((r) => matchesScope(r, scope))
      .limit(n)
      .toArray();
  },

  async queryLatest(scope: QueryScopeOptions = {}): Promise<SkinTemperatureRecord | undefined> {
    return db.temperature
      .orderBy("timestamp")
      .reverse()
      .filter((r) => matchesScope(r, scope))
      .first();
  },
};

export const ambientTemperatureRepo = {
  async add(record: AmbientTemperatureRecord): Promise<void> {
    await db.ambientTemperature.put(record);
  },

  async addBatch(records: AmbientTemperatureRecord[]): Promise<void> {
    await db.ambientTemperature.bulkPut(records);
  },

  async queryRange(startMs: number, endMs: number): Promise<AmbientTemperatureRecord[]> {
    return db.ambientTemperature
      .where("timestamp")
      .between(startMs, endMs, true, true)
      .toArray();
  },

  async queryLast(n: number): Promise<AmbientTemperatureRecord[]> {
    return db.ambientTemperature
      .orderBy("timestamp")
      .reverse()
      .limit(n)
      .toArray();
  },

  async queryLatest(): Promise<AmbientTemperatureRecord | undefined> {
    return db.ambientTemperature
      .orderBy("timestamp")
      .reverse()
      .first();
  },

  async queryToday(): Promise<AmbientTemperatureRecord[]> {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return this.queryRange(start.getTime(), Date.now());
  },
};

export const spO2Repo = {
  async add(record: SpO2Record): Promise<void> {
    await db.spO2.put(record);
  },

  async queryRange(
    startMs: number,
    endMs: number,
    scope: QueryScopeOptions = {}
  ): Promise<SpO2Record[]> {
    const rows = await db.spO2
      .where("timestamp")
      .between(startMs, endMs, true, true)
      .and((r) => matchesScope(r, scope))
      .toArray();
    return rows.sort((a, b) => a.timestamp - b.timestamp);
  },

  async queryLatest(scope: QueryScopeOptions = {}): Promise<SpO2Record | undefined> {
    return db.spO2
      .orderBy("timestamp")
      .reverse()
      .filter((r) => matchesScope(r, scope))
      .first();
  },
};

export const imuRepo = {
  async queryRange(
    startMs: number,
    endMs: number,
    scope: QueryScopeOptions = {}
  ): Promise<ImuSample[]> {
    const rows = await db.imuSamples
      .where("timestamp")
      .between(startMs, endMs, true, true)
      .and((r) => matchesScope(r, scope))
      .toArray();
    return rows.sort((a, b) => a.timestamp - b.timestamp);
  },

  async queryToday(scope: QueryScopeOptions = {}): Promise<ImuSample[]> {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return this.queryRange(start.getTime(), Date.now(), scope);
  },
};

export const sleepRepo = {
  async add(session: SleepSession): Promise<void> {
    const persist = async () => {
      await db.sleepSessions.put(session);
      if (!isSimulatorOrigin(session)) {
        await enqueueEntitySync("sleep_session", session.id);
      }
    };
    if (typeof db.transaction === "function") {
      await db.transaction("rw", [db.sleepSessions, db.syncQueue], persist);
    } else {
      await persist();
    }
  },

  async queryLast(n: number, scope: QueryScopeOptions = {}): Promise<SleepSession[]> {
    return db.sleepSessions
      .orderBy("startMs")
      .reverse()
      .filter((s) => matchesScope(s, scope))
      .limit(n)
      .toArray();
  },

  async queryRange(
    startMs: number,
    endMs: number,
    scope: QueryScopeOptions = {}
  ): Promise<SleepSession[]> {
    return db.sleepSessions
      .where("startMs")
      .between(startMs, endMs, true, true)
      .and((s) => matchesScope(s, scope))
      .toArray();
  },
};

export const activityRepo = {
  async add(session: ActivitySession): Promise<void> {
    const persist = async () => {
      await db.activitySessions.put(session);
      if (!isSimulatorOrigin(session)) {
        await enqueueEntitySync("activity_session", session.id);
      }
    };
    if (typeof db.transaction === "function") {
      await db.transaction("rw", [db.activitySessions, db.syncQueue], persist);
    } else {
      await persist();
    }
  },

  async queryToday(scope: QueryScopeOptions = {}): Promise<ActivitySession[]> {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return db.activitySessions
      .where("startMs")
      .between(start.getTime(), Date.now(), true, true)
      .and((a) => matchesScope(a, scope))
      .toArray();
  },

  async queryLast(n: number, scope: QueryScopeOptions = {}): Promise<ActivitySession[]> {
    return db.activitySessions
      .orderBy("startMs")
      .reverse()
      .filter((a) => matchesScope(a, scope))
      .limit(n)
      .toArray();
  },
};

export const dailySummaryRepo = {
  async upsert(summary: DailySummary): Promise<void> {
    await db.dailySummaries.put(summary);
  },

  async getByDate(date: string, deviceId: string): Promise<DailySummary | undefined> {
    return db.dailySummaries.get([date, deviceId]);
  },

  async queryLast(
    n: number,
    options: { deviceId?: string | null; includeSimulator?: boolean; simulatorOnly?: boolean } = {}
  ): Promise<DailySummary[]> {
    const { deviceId, includeSimulator = false, simulatorOnly = false } = options;
    return db.dailySummaries
      .orderBy("date")
      .reverse()
      .filter((s) => {
        const isSim = isSimulatorOrigin(s);
        if (simulatorOnly && !isSim) return false;
        if (!includeSimulator && isSim) return false;
        if (deviceId && s.deviceId !== deviceId) return false;
        return true;
      })
      .limit(n)
      .toArray();
  },
};

export const preferencesRepo = {
  async get() {
    return db.preferences.get("singleton");
  },

  async set(prefs: Partial<Omit<Parameters<typeof db.preferences.put>[0], "id">>) {
    const existing = await this.get();
    await db.preferences.put({
      id: "singleton",
      theme: "system",
      cloudSyncEnabled: false,
      maxHr: null,
      ageYears: null,
      weightKg: null,
      sleepGoalMinutes: 480,
      exportFormat: "json",
      ...existing,
      ...prefs,
    });
  },
};
