"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth/client";
import { Spinner } from "@/components/ui/spinner";

export default function AuthCallbackPage() {
  const router = useRouter();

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
              const res = await fetch("/api/profile");
              if (res.ok) {
                const data = await res.json();
                if (data.profile?.onboardingCompleted) {
                  router.replace("/");
                  return;
                }
              }
            } catch {
              // Ignore profile fetch failure and route to onboarding
            }

            router.replace("/onboarding");
            return;
          }
        } catch {
          // Retry on network/auth fetch error
        }

        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }

      if (active) {
        router.replace("/login?error=session_missing");
      }
    }

    checkSessionAndRoute();

    return () => {
      active = false;
    };
  }, [router]);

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
