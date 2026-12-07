import { create } from "zustand";

export type SyncState = "idle" | "syncing" | "synced" | "error" | "offline";

interface SyncStore {
  syncState: SyncState;
  pendingCount: number;
  lastSyncedAt: number | null;
  errorMessage: string | null;
  setSyncState: (state: SyncState) => void;
  setPendingCount: (count: number) => void;
  setLastSyncedAt: (timestamp: number | null) => void;
  setErrorMessage: (message: string | null) => void;
}

export const useSyncStore = create<SyncStore>((set) => ({
  syncState: "idle",
  pendingCount: 0,
  lastSyncedAt: null,
  errorMessage: null,
  setSyncState: (syncState) => set({ syncState }),
  setPendingCount: (pendingCount) => set({ pendingCount }),
  setLastSyncedAt: (lastSyncedAt) => set({ lastSyncedAt }),
  setErrorMessage: (errorMessage) => set({ errorMessage }),
}));

