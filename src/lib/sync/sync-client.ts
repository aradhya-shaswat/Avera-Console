import { db } from "@/lib/db/client/dexie";
import {
  LOCAL_ONLY_ENTITY_TYPES,
  serializeSyncEntityPayload,
  type SyncBatchRequest,
  type SyncBatchResponse,
  type SyncRecord,
} from "@/lib/contracts/sync";
import { isSimulatorOrigin } from "@/lib/contracts/provenance";
import { generateId } from "@/lib/utils";
import { useSyncStore } from "./sync-store";

export interface SyncOptions {
  deviceId?: string;
  maxBatchSize?: number;
  timeoutMs?: number;
}

export interface SyncResult {
  syncedCount: number;
  remainingCount: number;
  success: boolean;
  error?: string;
}

const DEFAULT_SYNC_TIMEOUT_MS = 15000;
const LOCAL_ONLY_SET = new Set<string>(LOCAL_ONLY_ENTITY_TYPES);

let inFlightSync: Promise<SyncResult> | null = null;

async function countPendingSafe(): Promise<number> {
  return db.syncQueue.where("status").equals("pending").count().catch(() => 0);
}

async function resolvePayloadForQueueItem(
  item: SyncRecord,
  fallbackDeviceId?: string
): Promise<Record<string, unknown> | undefined> {
  if (item.entityType === "heart_rate") {
    return (await db.heartRate.get(item.entityId)) as Record<string, unknown> | undefined;
  }
  if (item.entityType === "pulse_interval") {
    return (await db.pulseIntervals.get(item.entityId)) as Record<string, unknown> | undefined;
  }
  if (item.entityType === "skin_temperature" || item.entityType === "temperature") {
    return (await db.temperature.get(item.entityId)) as Record<string, unknown> | undefined;
  }
  if (item.entityType === "spo2") {
    return (await db.spO2.get(item.entityId)) as Record<string, unknown> | undefined;
  }
  if (item.entityType === "sleep_session") {
    return (await db.sleepSessions.get(item.entityId)) as Record<string, unknown> | undefined;
  }
  if (item.entityType === "activity_session") {
    return (await db.activitySessions.get(item.entityId)) as Record<string, unknown> | undefined;
  }
  if (item.entityType === "daily_summary") {
    let summary = await db.dailySummaries
      .filter((s) => s.id === item.entityId)
      .first();

    if (!summary) {
      summary = await db.dailySummaries
        .where("date")
        .equals(item.entityId)
        .first();
    }

    if (!summary && fallbackDeviceId) {
      const deviceSummaries = await db.dailySummaries
        .where("deviceId")
        .equals(fallbackDeviceId)
        .toArray()
        .catch(() => []);

      if (deviceSummaries.length === 1) {
        summary = deviceSummaries[0];
      } else if (deviceSummaries.length > 1) {
        summary = deviceSummaries.reduce((closest, curr) => {
          const diffCurr = Math.abs(curr.generatedAt - item.createdAt);
          const diffClosest = Math.abs(closest.generatedAt - item.createdAt);
          return diffCurr < diffClosest ? curr : closest;
        });
      }
    }

    if (summary) {
      if (!summary.id) {
        summary.id =
          item.entityId && item.entityId.length === 36
            ? item.entityId
            : generateId();
        await db.dailySummaries.put(summary).catch(() => {});
      }

      return {
        ...(summary as Record<string, unknown>),
        id: summary.id,
      };
    }
  }

  return undefined;
}

export async function quarantineSimulatorSyncQueue(): Promise<{
  quarantinedCount: number;
}> {
  if (typeof indexedDB === "undefined" || !db.syncQueue) {
    return { quarantinedCount: 0 };
  }

  try {
    const allQueueItems: SyncRecord[] = await db.syncQueue.toArray();
    const idsToRemove: string[] = [];

    for (const item of allQueueItems) {
      if (item.status === "synced") continue;

      if (LOCAL_ONLY_SET.has(item.entityType)) {
        idsToRemove.push(item.id);
        continue;
      }

      if (
        typeof item.errorMessage === "string" &&
        item.errorMessage.includes("SIMULATOR_DATA_NOT_ALLOWED")
      ) {
        idsToRemove.push(item.id);
        continue;
      }

      const payload = await resolvePayloadForQueueItem(item);
      if (payload && isSimulatorOrigin(payload)) {
        idsToRemove.push(item.id);
      }
    }

    if (idsToRemove.length > 0) {
      await db.syncQueue.bulkDelete(idsToRemove);
      const remaining = await countPendingSafe();
      useSyncStore.getState().setPendingCount(remaining);
    }

    return { quarantinedCount: idsToRemove.length };
  } catch {
    return { quarantinedCount: 0 };
  }
}

async function runSyncPendingRecords(options: SyncOptions = {}): Promise<SyncResult> {
  if (typeof window === "undefined" || typeof indexedDB === "undefined") {
    return { syncedCount: 0, remainingCount: 0, success: true };
  }

  // Always quarantine any pre-existing simulator entries from syncQueue without deleting local test data.
  await quarantineSimulatorSyncQueue();

  if (process.env.NEXT_PUBLIC_CLOUD_SYNC_ENABLED !== "true") {
    const remaining = await countPendingSafe();
    useSyncStore.getState().setPendingCount(remaining);
    return {
      syncedCount: 0,
      remainingCount: remaining,
      success: false,
      error: "Cloud sync is disabled",
    };
  }

  const { setSyncState, setPendingCount, setLastSyncedAt, setErrorMessage } =
    useSyncStore.getState();

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    const remaining = await countPendingSafe();
    setPendingCount(remaining);
    setSyncState("offline");
    return { syncedCount: 0, remainingCount: remaining, success: false, error: "Offline" };
  }

  const maxBatch = options.maxBatchSize ?? 50;
  const timeoutMs = options.timeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;

  try {
    const pendingItems: SyncRecord[] = await db.syncQueue
      .where("status")
      .equals("pending")
      .limit(maxBatch)
      .toArray();

    if (pendingItems.length === 0) {
      setSyncState("synced");
      setPendingCount(0);
      setErrorMessage(null);
      return { syncedCount: 0, remainingCount: 0, success: true };
    }

    setSyncState("syncing");

    const entities: SyncBatchRequest["entities"] = [];
    const sentRecordsByEntityId = new Map<string, SyncRecord[]>();
    const orphanedIds: string[] = [];
    const localValidationErrors: { id: string; reason: string }[] = [];

    for (const item of pendingItems) {
      if (LOCAL_ONLY_SET.has(item.entityType)) {
        orphanedIds.push(item.id);
        continue;
      }

      const payload = await resolvePayloadForQueueItem(item, options.deviceId);
      if (!payload) {
        orphanedIds.push(item.id);
        continue;
      }

      // Remove simulator-originated entries from cloud queue while leaving underlying local Dexie records untouched.
      if (isSimulatorOrigin(payload)) {
        orphanedIds.push(item.id);
        continue;
      }

      const serialized = serializeSyncEntityPayload(
        item.entityType,
        payload,
        options.deviceId
      );

      if (!serialized.ok) {
        localValidationErrors.push({ id: item.id, reason: serialized.reason });
        continue;
      }

      const canonicalId = String(serialized.data.id);
      entities.push({
        type: serialized.type,
        data: serialized.data,
        localVersion: item.localVersion,
      });

      const list = sentRecordsByEntityId.get(canonicalId) ?? [];
      list.push(item);
      sentRecordsByEntityId.set(canonicalId, list);
    }

    if (orphanedIds.length > 0) {
      await db.syncQueue.bulkDelete(orphanedIds).catch(() => {});
    }

    for (const errItem of localValidationErrors) {
      await db.syncQueue
        .update(errItem.id, {
          status: "error",
          errorMessage: errItem.reason,
        })
        .catch(() => {});
    }

    if (entities.length === 0) {
      const remaining = await countPendingSafe();
      setPendingCount(remaining);
      if (localValidationErrors.length > 0) {
        const msg = localValidationErrors[0].reason;
        setSyncState("error");
        setErrorMessage(msg);
        return { syncedCount: 0, remainingCount: remaining, success: false, error: msg };
      }
      setSyncState(remaining === 0 ? "synced" : "idle");
      setErrorMessage(null);
      return { syncedCount: 0, remainingCount: remaining, success: true };
    }

    const firstEntityDeviceId =
      typeof entities[0]?.data?.deviceId === "string"
        ? (entities[0].data.deviceId as string)
        : undefined;
    const envelopeDeviceId = options.deviceId ?? firstEntityDeviceId ?? "AVERA-ARM-01";

    const batchRequest: SyncBatchRequest = {
      deviceId: envelopeDeviceId,
      entities,
    };

    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer =
      controller !== null ? setTimeout(() => controller.abort(), timeoutMs) : null;

    let res: Response;
    try {
      res = await fetch("/api/sync", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(batchRequest),
        signal: controller?.signal,
      });
    } finally {
      if (timer !== null) clearTimeout(timer);
    }

    if (!res.ok) {
      const errorJson = await res.json().catch(() => ({}));
      const msg = errorJson.error || `Sync error (HTTP ${res.status})`;
      const remaining = await countPendingSafe();
      setPendingCount(remaining);
      setSyncState("error");
      setErrorMessage(msg);
      return { syncedCount: 0, remainingCount: remaining, success: false, error: msg };
    }

    const responseData: SyncBatchResponse = await res.json();
    const now = Date.now();

    const updateIfSameVersion = async (
      entityId: string,
      patch: Partial<SyncRecord>
    ) => {
      const sentItems = sentRecordsByEntityId.get(entityId) ?? [];
      for (const sentItem of sentItems) {
        const current = await db.syncQueue.get(sentItem.id);
        if (!current) continue;
        // Never mark a newer local revision as synced/settled from an older in-flight upload.
        if (current.localVersion !== sentItem.localVersion) continue;
        await db.syncQueue.update(sentItem.id, patch);
      }
    };

    if (Array.isArray(responseData.accepted)) {
      for (const acceptedId of responseData.accepted) {
        const sentItems = sentRecordsByEntityId.get(acceptedId) ?? [];
        const syncedVer =
          sentItems.length > 0 ? sentItems[sentItems.length - 1].localVersion : null;
        await updateIfSameVersion(acceptedId, {
          status: "synced",
          syncedAt: now,
          remoteVersion: syncedVer,
          errorMessage: null,
        });
      }
    }

    if (Array.isArray(responseData.conflicts)) {
      for (const conflict of responseData.conflicts) {
        const serverVerRaw = conflict.serverVersion?.localVersion;
        const remoteVersion =
          typeof serverVerRaw === "number" ? serverVerRaw : null;
        await updateIfSameVersion(conflict.entityId, {
          status: "conflict",
          remoteVersion,
          errorMessage: "Server holds newer version",
        });
      }
    }

    if (Array.isArray(responseData.rejected)) {
      for (const rej of responseData.rejected) {
        await updateIfSameVersion(rej.entityId, {
          status: "error",
          errorMessage: rej.reason,
        });
      }
    }

    const oneDayAgo = now - 86400000;
    await db.syncQueue
      .where("status")
      .equals("synced")
      .and((r) => (r.syncedAt ?? 0) < oneDayAgo)
      .delete()
      .catch(() => {});

    const remaining = await countPendingSafe();
    const acceptedCount = responseData.accepted?.length ?? 0;
    const rejectedCount = responseData.rejected?.length ?? 0;
    const conflictCount = responseData.conflicts?.length ?? 0;
    const hadBatchErrors = rejectedCount > 0 || localValidationErrors.length > 0;

    setPendingCount(remaining);
    if (acceptedCount > 0) {
      setLastSyncedAt(now);
    }

    if (hadBatchErrors) {
      const firstReason =
        responseData.rejected?.[0]?.reason ?? localValidationErrors[0]?.reason ?? "Some records were rejected";
      setSyncState("error");
      setErrorMessage(firstReason);
      return {
        syncedCount: acceptedCount,
        remainingCount: remaining,
        success: false,
        error: firstReason,
      };
    }

    if (conflictCount > 0) {
      setSyncState("error");
      setErrorMessage("Version conflict detected with cloud summary");
      return {
        syncedCount: acceptedCount,
        remainingCount: remaining,
        success: false,
        error: "Version conflict detected with cloud summary",
      };
    }

    setSyncState(remaining === 0 ? "synced" : "idle");
    setErrorMessage(null);

    return {
      syncedCount: acceptedCount,
      remainingCount: remaining,
      success: true,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    const message = isAbort
      ? "Sync request timed out"
      : err instanceof Error
      ? err.message
      : "Sync failed";
    const remaining = await countPendingSafe();
    setPendingCount(remaining);
    setSyncState(
      typeof navigator !== "undefined" && !navigator.onLine ? "offline" : "error"
    );
    setErrorMessage(message);
    return { syncedCount: 0, remainingCount: remaining, success: false, error: message };
  }
}

export function syncPendingRecords(options: SyncOptions = {}): Promise<SyncResult> {
  if (inFlightSync) {
    return inFlightSync;
  }
  const promise = runSyncPendingRecords(options).finally(() => {
    if (inFlightSync === promise) {
      inFlightSync = null;
    }
  });
  inFlightSync = promise;
  return promise;
}

export function startAutoSync(intervalMs = 30000): () => void {
  if (typeof window === "undefined") return () => {};

  const runSync = () => {
    syncPendingRecords().catch(() => {});
  };

  runSync();

  const timer = setInterval(runSync, intervalMs);

  const handleOnline = () => {
    useSyncStore.getState().setSyncState("idle");
    runSync();
  };

  const handleOffline = () => {
    useSyncStore.getState().setSyncState("offline");
  };

  window.addEventListener("online", handleOnline);
  window.addEventListener("offline", handleOffline);

  return () => {
    clearInterval(timer);
    window.removeEventListener("online", handleOnline);
    window.removeEventListener("offline", handleOffline);
  };
}
