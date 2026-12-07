import { describe, it, expect, beforeEach } from "vitest";
import { useSyncStore } from "@/lib/sync/sync-store";
import { syncPendingRecords, startAutoSync } from "@/lib/sync/sync-client";

describe("Sync Store", () => {
  beforeEach(() => {
    useSyncStore.setState({
      syncState: "idle",
      pendingCount: 0,
      lastSyncedAt: null,
      errorMessage: null,
    });
  });

  it("initializes with default idle state", () => {
    const state = useSyncStore.getState();
    expect(state.syncState).toBe("idle");
    expect(state.pendingCount).toBe(0);
    expect(state.lastSyncedAt).toBeNull();
  });

  it("updates syncState and pendingCount", () => {
    useSyncStore.getState().setSyncState("syncing");
    useSyncStore.getState().setPendingCount(15);
    useSyncStore.getState().setLastSyncedAt(1731175000000);

    const state = useSyncStore.getState();
    expect(state.syncState).toBe("syncing");
    expect(state.pendingCount).toBe(15);
    expect(state.lastSyncedAt).toBe(1731175000000);
  });
});

describe("Sync Client", () => {
  it("executes syncPendingRecords safely without throwing in test environment", async () => {
    const result = await syncPendingRecords({ deviceId: "AVERA-TEST-01" });
    expect(result).toBeDefined();
    expect(typeof result.success).toBe("boolean");
  });

  it("cleans up auto-sync timer on unsubscribe", () => {
    const unsub = startAutoSync(10000);
    expect(typeof unsub).toBe("function");
    expect(() => unsub()).not.toThrow();
  });
});

