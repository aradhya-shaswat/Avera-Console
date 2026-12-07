import "server-only";
import { type NextRequest, NextResponse } from "next/server";
import {
  SyncBatchRequestSchema,
  parseSyncEntityPayload,
  SIMULATOR_REJECT_REASON,
  type NormalizedDailySummarySync,
  type ParsedSyncEntity,
} from "@/lib/contracts/sync";
import { detectSimulatorOrigin } from "@/lib/contracts/provenance";
import { getServerDb } from "@/lib/db/server/drizzle";
import { serverUserRepo } from "@/lib/db/server/repositories";
import { resolveSyncAuth } from "@/lib/sync/sync-auth";
import {
  dailySummaries,
  heartRateRecords,
  pulseIntervalRecords,
  spo2Records,
  skinTemperatureRecords,
  sleepSessions,
  activitySessions,
} from "@/lib/db/server/schema";
import { gte, eq, and, or, lt, lte } from "drizzle-orm";

export const dynamic = "force-dynamic";

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

const OWNERSHIP_FIELDS = ["userId", "user_id", "externalId", "external_id"] as const;

function hasConflictingOwnership(
  record: Record<string, unknown>,
  allowedIds: Set<string>
): boolean {
  for (const field of OWNERSHIP_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(record, field) && record[field] !== undefined) {
      const value = record[field];
      if (typeof value !== "string" || !allowedIds.has(value)) {
        return true;
      }
    }
  }
  return false;
}

function isTransientDbError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  return (
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("econnrefused") ||
    msg.includes("econnreset") ||
    msg.includes("enotfound") ||
    msg.includes("etimedout") ||
    msg.includes("fetch failed") ||
    msg.includes("connection") ||
    msg.includes("unavailable")
  );
}

type OwnedSyncTable =
  | typeof heartRateRecords
  | typeof pulseIntervalRecords
  | typeof spo2Records
  | typeof skinTemperatureRecords
  | typeof sleepSessions
  | typeof activitySessions;

async function insertOwnedEntity(
  db: ReturnType<typeof getServerDb>,
  table: OwnedSyncTable,
  values: Record<string, unknown>,
  entityId: string,
  ownerUserId: string,
  accepted: string[],
  rejected: { entityId: string; reason: string }[]
) {
  // All telemetry sync tables share `id` (PK) and `userId` (owner UUID FK).
  const target = table as typeof heartRateRecords;
  const inserted = await db
    .insert(target)
    .values(values as typeof heartRateRecords.$inferInsert)
    .onConflictDoNothing()
    .returning({ id: target.id });

  if (inserted.length > 0) {
    accepted.push(entityId);
    return;
  }

  const existing = await db
    .select({ userId: target.userId })
    .from(target)
    .where(eq(target.id, entityId))
    .limit(1);

  if (existing.length > 0 && existing[0].userId === ownerUserId) {
    accepted.push(entityId);
  } else {
    rejected.push({
      entityId,
      reason: "Forbidden: entity ownership conflict",
    });
  }
}

function formatSummaryConflict(row: typeof dailySummaries.$inferSelect): Record<string, unknown> {
  const generatedAtMs =
    row.generatedAt instanceof Date
      ? row.generatedAt.getTime()
      : new Date(row.generatedAt as unknown as string | number).getTime();

  return {
    id: row.id,
    deviceId: row.deviceId,
    date: row.date,
    recoveryScore: row.recoveryScore,
    strain: row.strain,
    activityIndex: row.activityIndex,
    stepCount: row.stepCount,
    activeMinutes: row.activeMinutes,
    restingHr: row.restingHr,
    overnightHrv: row.overnightHrv,
    overnightPrvRmssd: row.overnightPrvRmssd,
    sleepDurationMinutes: row.sleepDurationMinutes,
    avgSpO2: row.avgSpO2,
    avgTemperatureDeviation: row.avgTemperatureDeviation,
    avgSkinTempCelsius: row.avgSkinTempCelsius,
    avgRespiratoryRate: row.avgRespiratoryRate,
    algorithmVersion: row.algorithmVersion,
    generatedAt: Number.isFinite(generatedAtMs) ? generatedAtMs : null,
    localVersion: row.localVersion ?? 1,
  };
}

function getRowGeneratedAtMs(row: { generatedAt: Date | string | number }): number {
  if (row.generatedAt instanceof Date) {
    return row.generatedAt.getTime();
  }
  const ms = new Date(row.generatedAt).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

async function upsertOwnedDailySummary(
  db: ReturnType<typeof getServerDb>,
  data: NormalizedDailySummarySync,
  localVersion: number,
  ownerUserId: string,
  accepted: string[],
  conflicts: { entityId: string; serverVersion: Record<string, unknown> }[],
  rejected: { entityId: string; reason: string }[]
) {
  const incomingGeneratedAt = new Date(data.generatedAt);
  const now = new Date();

  const existingById = await db
    .select({ id: dailySummaries.id, userId: dailySummaries.userId })
    .from(dailySummaries)
    .where(eq(dailySummaries.id, data.id))
    .limit(1);

  if (existingById.length > 0 && existingById[0].userId !== ownerUserId) {
    rejected.push({
      entityId: data.id,
      reason: "Forbidden: entity ownership conflict",
    });
    return;
  }

  const inserted = await db
    .insert(dailySummaries)
    .values({
      id: data.id,
      userId: ownerUserId,
      deviceId: data.deviceId,
      date: data.date,
      recoveryScore: data.recoveryScore,
      strain: data.strain,
      activityIndex: data.activityIndex,
      stepCount: data.stepCount,
      activeMinutes: data.activeMinutes,
      restingHr: data.restingHr,
      overnightHrv: data.overnightHrv,
      overnightPrvRmssd: data.overnightPrvRmssd,
      sleepDurationMinutes: data.sleepDurationMinutes,
      avgSpO2: data.avgSpO2,
      avgTemperatureDeviation: data.avgTemperatureDeviation,
      avgSkinTempCelsius: data.avgSkinTempCelsius,
      avgRespiratoryRate: data.avgRespiratoryRate,
      algorithmVersion: data.algorithmVersion,
      generatedAt: incomingGeneratedAt,
      syncedAt: now,
      localVersion,
    })
    .onConflictDoNothing()
    .returning({ id: dailySummaries.id });

  if (inserted.length > 0) {
    accepted.push(data.id);
    return;
  }

  const idRecheck = await db
    .select({ id: dailySummaries.id, userId: dailySummaries.userId })
    .from(dailySummaries)
    .where(eq(dailySummaries.id, data.id))
    .limit(1);

  if (idRecheck.length > 0 && idRecheck[0].userId !== ownerUserId) {
    rejected.push({
      entityId: data.id,
      reason: "Forbidden: entity ownership conflict",
    });
    return;
  }

  const existingByKey = await db
    .select()
    .from(dailySummaries)
    .where(
      and(
        eq(dailySummaries.userId, ownerUserId),
        eq(dailySummaries.deviceId, data.deviceId),
        eq(dailySummaries.date, data.date)
      )
    )
    .limit(1);

  if (existingByKey.length === 0) {
    rejected.push({
      entityId: data.id,
      reason: "Conflict: unable to resolve existing daily summary record",
    });
    return;
  }

  const existingRow = existingByKey[0];
  const existingVer =
    typeof existingRow.localVersion === "number" ? existingRow.localVersion : 1;
  const existingGenMs = getRowGeneratedAtMs(existingRow);

  const isStale =
    localVersion < existingVer ||
    (localVersion === existingVer && data.generatedAt < existingGenMs);

  if (isStale) {
    conflicts.push({
      entityId: data.id,
      serverVersion: formatSummaryConflict(existingRow),
    });
    return;
  }

  const updated = await db
    .update(dailySummaries)
    .set({
      recoveryScore: data.recoveryScore,
      strain: data.strain,
      activityIndex: data.activityIndex,
      stepCount: data.stepCount,
      activeMinutes: data.activeMinutes,
      restingHr: data.restingHr,
      overnightHrv: data.overnightHrv,
      overnightPrvRmssd: data.overnightPrvRmssd,
      sleepDurationMinutes: data.sleepDurationMinutes,
      avgSpO2: data.avgSpO2,
      avgTemperatureDeviation: data.avgTemperatureDeviation,
      avgSkinTempCelsius: data.avgSkinTempCelsius,
      avgRespiratoryRate: data.avgRespiratoryRate,
      algorithmVersion: data.algorithmVersion,
      generatedAt: incomingGeneratedAt,
      syncedAt: new Date(),
      localVersion,
    })
    .where(
      and(
        eq(dailySummaries.id, existingRow.id),
        eq(dailySummaries.userId, ownerUserId),
        or(
          lt(dailySummaries.localVersion, localVersion),
          and(
            eq(dailySummaries.localVersion, localVersion),
            lte(dailySummaries.generatedAt, incomingGeneratedAt)
          )
        )
      )
    )
    .returning({ id: dailySummaries.id });

  if (updated.length > 0) {
    accepted.push(data.id);
    return;
  }

  const latestRows = await db
    .select()
    .from(dailySummaries)
    .where(eq(dailySummaries.id, existingRow.id))
    .limit(1);

  if (latestRows.length > 0) {
    conflicts.push({
      entityId: data.id,
      serverVersion: formatSummaryConflict(latestRows[0]),
    });
  } else {
    rejected.push({
      entityId: data.id,
      reason: "Concurrent modification prevented summary update",
    });
  }
}

export async function GET(request: NextRequest) {
  const authResult = await resolveSyncAuth(request);
  if (!authResult.ok) {
    return jsonError(authResult.error, authResult.status);
  }
  const userId = authResult.userId;

  for (const param of OWNERSHIP_FIELDS) {
    const requestedOwner = request.nextUrl.searchParams.get(param);
    if (requestedOwner !== null && requestedOwner !== userId) {
      return jsonError("Forbidden", 403);
    }
  }

  if (process.env.NEXT_PUBLIC_CLOUD_SYNC_ENABLED !== "true") {
    return jsonError("Cloud sync is not enabled", 403);
  }

  const since = request.nextUrl.searchParams.get("since");
  const sinceMs = since !== null ? Number(since) : 0;
  if (!Number.isFinite(sinceMs) || sinceMs < 0) {
    return jsonError("Invalid since parameter", 400);
  }

  try {
    const user = await serverUserRepo.getOrCreateUser(userId);
    const db = getServerDb();
    const summaries = await db
      .select()
      .from(dailySummaries)
      .where(
        and(
          eq(dailySummaries.userId, user.id),
          gte(dailySummaries.syncedAt, new Date(sinceMs))
        )
      );

    return NextResponse.json({
      status: "connected",
      branch: process.env.NEON_BRANCH ?? "production",
      user: { id: user.id, externalId: user.externalId },
      summaries,
      serverTime: Date.now(),
    });
  } catch (error) {
    console.error("Sync GET error:", error instanceof Error ? error.message : "Database error");
    if (!process.env.DATABASE_URL || isTransientDbError(error)) {
      return jsonError(
        process.env.DATABASE_URL ? "Service temporarily unavailable" : "Cloud sync is not configured",
        503
      );
    }
    return jsonError("Database error", 500);
  }
}

export async function POST(request: NextRequest) {
  const authResult = await resolveSyncAuth(request);
  if (!authResult.ok) {
    return jsonError(authResult.error, authResult.status);
  }
  const userId = authResult.userId;

  if (process.env.NEXT_PUBLIC_CLOUD_SYNC_ENABLED !== "true") {
    return jsonError("Cloud sync is not enabled", 403);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  if (
    body &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    hasConflictingOwnership(body as Record<string, unknown>, new Set([userId]))
  ) {
    return jsonError("Forbidden: ownership mismatch", 403);
  }

  const envelopeSimCheck =
    body && typeof body === "object" && !Array.isArray(body)
      ? detectSimulatorOrigin({
          source: (body as Record<string, unknown>).source,
          origin: (body as Record<string, unknown>).origin,
          transport: (body as Record<string, unknown>).transport,
          isSimulated: (body as Record<string, unknown>).isSimulated,
          is_simulated: (body as Record<string, unknown>).is_simulated,
          simulated: (body as Record<string, unknown>).simulated,
        })
      : { isSimulator: false, reasons: [] };

  const parsed = SyncBatchRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(`Validation failed: ${parsed.error.message}`, 422);
  }

  const { deviceId, entities } = parsed.data;

  if (!process.env.DATABASE_URL) {
    return jsonError("Cloud sync is not configured", 503);
  }

  try {
    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    let needsDbOwnerCheck = false;

    for (const entity of entities) {
      const entityData = entity.data as Record<string, unknown>;
      if (hasConflictingOwnership(entityData, new Set([userId]))) {
        // Non-UUID conflicting values can never match internal user UUID; reject without DB calls.
        const anyUuidCandidate = OWNERSHIP_FIELDS.some(
          (f) =>
            typeof entityData[f] === "string" &&
            uuidPattern.test(entityData[f] as string)
        );
        if (!anyUuidCandidate) {
          return jsonError("Forbidden: ownership override rejected", 403);
        }
        needsDbOwnerCheck = true;
      }
    }

    const accepted: string[] = [];
    const conflicts: { entityId: string; serverVersion: Record<string, unknown> }[] = [];
    const rejected: { entityId: string; reason: string }[] = [];
    const persistable: {
      entityId: string;
      localVersion: number;
      normalized: ParsedSyncEntity;
      raw: Record<string, unknown>;
    }[] = [];

    for (const entity of entities) {
      const entityData = entity.data as Record<string, unknown>;
      const rawId =
        typeof entityData.id === "string" && entityData.id.trim().length > 0
          ? entityData.id
          : "unknown";

      if (envelopeSimCheck.isSimulator) {
        rejected.push({
          entityId: rawId,
          reason: SIMULATOR_REJECT_REASON,
        });
        continue;
      }

      const validation = parseSyncEntityPayload(
        { type: entity.type, data: entityData },
        deviceId
      );

      if (!validation.ok) {
        rejected.push({
          entityId: validation.entityId,
          reason: validation.reason,
        });
        continue;
      }

      persistable.push({
        entityId: validation.entityId,
        localVersion: entity.localVersion,
        normalized: validation.entity,
        raw: entityData,
      });
    }

    // Do not create users or execute DB writes if no persistable non-simulator entities exist (unless UUID ownership verify needed).
    if (persistable.length === 0 && !needsDbOwnerCheck) {
      return NextResponse.json({
        accepted,
        conflicts,
        rejected,
        branch: process.env.NEON_BRANCH ?? "production",
        serverTime: Date.now(),
      });
    }

    const user = await serverUserRepo.getOrCreateUser(userId);
    const allowedOwnerIds = new Set([userId, user.id]);
    for (const entity of entities) {
      const entityData = entity.data as Record<string, unknown>;
      if (hasConflictingOwnership(entityData, allowedOwnerIds)) {
        return jsonError("Forbidden: ownership override rejected", 403);
      }
    }

    if (persistable.length === 0) {
      return NextResponse.json({
        accepted,
        conflicts,
        rejected,
        branch: process.env.NEON_BRANCH ?? "production",
        serverTime: Date.now(),
      });
    }

    const db = getServerDb();
    const syncedAt = new Date();

    for (const item of persistable) {
      const { normalized, entityId, localVersion } = item;

      if (normalized.type === "daily_summary") {
        await upsertOwnedDailySummary(
          db,
          normalized.data,
          localVersion,
          user.id,
          accepted,
          conflicts,
          rejected
        );
      } else if (normalized.type === "skin_temperature") {
        await insertOwnedEntity(
          db,
          skinTemperatureRecords,
          {
            id: entityId,
            userId: user.id,
            deviceId: normalized.data.deviceId,
            celsius: normalized.data.celsius,
            deviationFromBaseline: normalized.data.deviationFromBaseline,
            isEstimate: normalized.data.isEstimate,
            quality: normalized.data.quality,
            source: normalized.data.source,
            algorithmVersion: normalized.data.algorithmVersion,
            recordedAt: new Date(normalized.data.timestamp),
            syncedAt,
            localVersion,
          },
          entityId,
          user.id,
          accepted,
          rejected
        );
      } else if (normalized.type === "spo2") {
        await insertOwnedEntity(
          db,
          spo2Records,
          {
            id: entityId,
            userId: user.id,
            deviceId: normalized.data.deviceId,
            percent: normalized.data.percent,
            confidence: normalized.data.confidence,
            quality: normalized.data.quality,
            isEstimate: normalized.data.isEstimate,
            source: normalized.data.source,
            algorithmVersion: normalized.data.algorithmVersion,
            recordedAt: new Date(normalized.data.timestamp),
            syncedAt,
            localVersion,
          },
          entityId,
          user.id,
          accepted,
          rejected
        );
      } else if (normalized.type === "heart_rate") {
        await insertOwnedEntity(
          db,
          heartRateRecords,
          {
            id: entityId,
            userId: user.id,
            deviceId: normalized.data.deviceId,
            bpm: normalized.data.bpm,
            confidence: normalized.data.confidence,
            quality: normalized.data.quality,
            source: normalized.data.source,
            algorithmVersion: normalized.data.algorithmVersion,
            recordedAt: new Date(normalized.data.timestamp),
            syncedAt,
            localVersion,
          },
          entityId,
          user.id,
          accepted,
          rejected
        );
      } else if (normalized.type === "pulse_interval") {
        await insertOwnedEntity(
          db,
          pulseIntervalRecords,
          {
            id: entityId,
            userId: user.id,
            deviceId: normalized.data.deviceId,
            intervalMs: normalized.data.intervalMs,
            rrIntervalMs: normalized.data.rrIntervalMs,
            artifactFlag: normalized.data.artifactFlag,
            source: normalized.data.source,
            algorithmVersion: normalized.data.algorithmVersion,
            recordedAt: new Date(normalized.data.timestamp),
            syncedAt,
            localVersion,
          },
          entityId,
          user.id,
          accepted,
          rejected
        );
      } else if (normalized.type === "sleep_session") {
        await insertOwnedEntity(
          db,
          sleepSessions,
          {
            id: entityId,
            userId: user.id,
            deviceId: normalized.data.deviceId,
            startAt: new Date(normalized.data.startMs),
            endAt: new Date(normalized.data.endMs),
            durationMinutes: normalized.data.durationMinutes,
            inBedMinutes: normalized.data.inBedMinutes,
            lightMinutes: normalized.data.lightMinutes,
            deepMinutes: normalized.data.deepMinutes,
            remMinutes: normalized.data.remMinutes,
            awakeMinutes: normalized.data.awakeMinutes,
            cycles: normalized.data.cycles,
            stages: normalized.data.stages,
            avgHrDuringSleep: normalized.data.avgHrDuringSleep,
            avgHrvDuringSleep: normalized.data.avgHrvDuringSleep,
            respiratoryDisturbanceIndex: normalized.data.respiratoryDisturbanceIndex,
            source: normalized.data.source,
            isEstimate: normalized.data.isEstimate,
            algorithmVersion: normalized.data.algorithmVersion,
            syncedAt,
            localVersion,
          },
          entityId,
          user.id,
          accepted,
          rejected
        );
      } else if (normalized.type === "activity_session") {
        await insertOwnedEntity(
          db,
          activitySessions,
          {
            id: entityId,
            userId: user.id,
            deviceId: normalized.data.deviceId,
            type: normalized.data.type,
            startAt: new Date(normalized.data.startMs),
            endAt: new Date(normalized.data.endMs),
            durationMinutes: normalized.data.durationMinutes,
            strain: normalized.data.strain,
            avgHr: normalized.data.avgHr,
            maxHr: normalized.data.maxHr,
            hrZones: normalized.data.hrZones,
            kilojoules: normalized.data.kilojoules,
            source: normalized.data.source,
            algorithmVersion: normalized.data.algorithmVersion,
            syncedAt,
            localVersion,
          },
          entityId,
          user.id,
          accepted,
          rejected
        );
      }
    }

    return NextResponse.json({
      accepted,
      conflicts,
      rejected,
      branch: process.env.NEON_BRANCH ?? "production",
      serverTime: Date.now(),
    });
  } catch (error) {
    console.error("Sync POST error:", error instanceof Error ? error.message : "Sync failed");
    if (isTransientDbError(error)) {
      return jsonError("Service temporarily unavailable", 503);
    }
    return jsonError("Failed to process sync batch", 500);
  }
}
