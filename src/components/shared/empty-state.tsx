"use client";

import { useRouter } from "next/navigation";
import { useDeviceStore } from "@/store";
import { RefreshCw } from "lucide-react";

interface EmptyStateProps {
  title?: string;
  description?: string;
  actionText?: string;
  onAction?: () => void;
  hideAction?: boolean;
}

export function EmptyState({
  title,
  description,
  actionText = "Go to Devices",
  onAction,
  hideAction = false,
}: EmptyStateProps) {
  const router = useRouter();
  const { deviceState } = useDeviceStore();

  function handleClick() {
    if (onAction) {
      onAction();
    } else {
      router.push("/devices");
    }
  }

  const isConnecting =
    deviceState.connectionState === "connecting" ||
    deviceState.connectionState === "scanning";

  return (
    <div className="flex flex-col items-center justify-center h-full min-h-[280px] p-8 text-center select-none max-w-md mx-auto">
      {title && (
        <h2 className="text-sm font-mono uppercase tracking-[0.2em] text-foreground mb-2">
          {title}
        </h2>
      )}
      {description && (
        <p className="text-xs sm:text-sm font-sans text-muted leading-relaxed mb-5">
          {description}
        </p>
      )}
      {!hideAction && (
        <button
          onClick={handleClick}
          disabled={isConnecting}
          className="flex items-center gap-2 px-4 py-2 font-mono text-xs uppercase tracking-widest rounded border border-border hover:border-foreground/60 text-foreground transition-colors disabled:opacity-50"
        >
          {isConnecting && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
          <span>{isConnecting ? "Connecting..." : actionText}</span>
        </button>
      )}
    </div>
  );
}
