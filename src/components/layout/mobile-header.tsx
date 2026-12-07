"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bluetooth, FlaskConical, Settings } from "lucide-react";
import { useDeviceStore } from "@/store";
import { cn } from "@/lib/utils";

const ROUTE_TITLES: Record<string, string> = {
  "/": "Overview",
  "/vitals": "Vitals",
  "/recovery": "Recovery",
  "/sleep": "Sleep",
  "/activity": "Activity",
  "/devices": "Devices",
  "/lab": "Lab",
  "/settings": "Settings",
};

export function MobileHeader() {
  const pathname = usePathname();
  const { deviceState } = useDeviceStore();
  const isConnected = deviceState.connectionState === "connected";

  const title = ROUTE_TITLES[pathname] || "";

  return (
    <header className="md:hidden flex items-center justify-between h-13 px-4 border-b border-border-subtle bg-surface/90 backdrop-blur-md select-none shrink-0 z-30 sticky top-0">
      <div className="flex items-center gap-2 min-w-0">
        <Link href="/" className="font-display text-xl tracking-tight text-foreground font-normal shrink-0">
          AVERA
        </Link>
        {title && (
          <>
            <span className="text-muted/30 font-mono text-sm shrink-0">/</span>
            <span className="font-mono text-xs uppercase tracking-widest text-muted font-medium truncate">
              {title}
            </span>
          </>
        )}
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <Link
          href="/devices"
          aria-label="Devices"
          className="p-2 text-muted hover:text-foreground rounded-lg transition-colors"
        >
          <Bluetooth className={cn("h-4 w-4", isConnected ? "text-foreground" : "text-muted")} />
        </Link>

        <Link
          href="/lab"
          aria-label="AVERA Lab"
          className="p-2 text-muted hover:text-foreground rounded-lg transition-colors"
        >
          <FlaskConical className="h-4 w-4" />
        </Link>

        <Link
          href="/settings"
          aria-label="Settings"
          className="p-2 text-muted hover:text-foreground rounded-lg transition-colors"
        >
          <Settings className="h-4 w-4" />
        </Link>
      </div>
    </header>
  );
}
