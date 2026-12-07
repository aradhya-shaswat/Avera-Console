"use client";

import { useEffect, useRef } from "react";
import {
  quarantineSimulatorSyncQueue,
  startAutoSync,
} from "@/lib/sync/sync-client";
import { deviceManager } from "@/lib/devices/device-manager";

export function SyncProvider({ children }: { children: React.ReactNode }) {
  const hasAttempted = useRef(false);

  useEffect(() => {
    // Scrub any legacy simulator entries from cloud syncQueue on startup while preserving local simulator data.
    quarantineSimulatorSyncQueue().catch(() => {});

    const unsub =
      process.env.NEXT_PUBLIC_CLOUD_SYNC_ENABLED === "true"
        ? startAutoSync(30000)
        : () => {};
    if (!hasAttempted.current) {
      hasAttempted.current = true;
      deviceManager.autoReconnect().catch(() => {});
    }
    return unsub;
  }, []);

  return <>{children}</>;
}

