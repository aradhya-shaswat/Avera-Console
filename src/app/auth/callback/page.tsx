"use client";

import { useEffect } from "react";
import { authClient } from "@/lib/auth/client";
import { Spinner } from "@/components/ui/spinner";

export default function AuthCallbackPage() {
  useEffect(() => {
    let active = true;

    async function checkSessionAndRoute() {
      // Allow up to 4 attempts (0.5s, 1s, 1.5s, 2s) to account for OAuth cookies/tokens setting
      for (let attempt = 0; attempt < 4; attempt++) {
        if (!active) return;

        try {
          const sessionRes = await authClient.getSession();
          if (sessionRes?.data?.user) {
            try {
              const res = await fetch("/api/profile", { cache: "no-store" });
              const redirectedToLogin =
                res.redirected && new URL(res.url, window.location.origin).pathname === "/login";
              if (res.status === 401 || redirectedToLogin) {
                await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
                continue;
              }
              if (res.ok) {
                const data = await res.json();
                if (data.profile?.onboardingCompleted) {
                  window.location.replace("/");
                  return;
                }
                window.location.replace("/onboarding");
                return;
              }
            } catch {
              // Ignore profile fetch failure and route to onboarding
            }

            window.location.replace("/onboarding");
            return;
          }
        } catch {
          // Retry on network/auth fetch error
        }

        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }

      if (active) {
        window.location.replace("/login?error=session_missing");
      }
    }

    checkSessionAndRoute();

    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-background select-none p-6 text-center">
      <div className="space-y-4 max-w-sm animate-fade-in flex flex-col items-center">
        <h1 className="font-display text-3xl tracking-tight text-foreground font-normal">AVERA</h1>
        <div className="flex justify-center py-2">
          <Spinner size="md" />
        </div>
      </div>
    </div>
  );
}
