"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useUserProfile } from "@/lib/auth/use-profile";
import { Spinner } from "@/components/ui/spinner";

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { user, profile, hasResolvedInitialAuth } = useUserProfile();

  useEffect(() => {
    if (!hasResolvedInitialAuth) return;

    if (!user) {
      router.replace("/login");
      return;
    }

    if (profile && !profile.onboardingCompleted) {
      router.replace("/onboarding");
    }
  }, [user, profile, hasResolvedInitialAuth, router]);

  if (!hasResolvedInitialAuth || !user || (profile && !profile.onboardingCompleted)) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-background select-none">
        <Spinner size="md" />
      </div>
    );
  }

  return <>{children}</>;
}
