import type { NextRequest } from "next/server";
import { auth } from "@/lib/auth/server";

export type SyncAuthResult =
  | { ok: true; userId: string }
  | { ok: false; status: 401 | 503; error: string };

/**
 * Verifies the caller's Neon Auth server-side session exclusively.
 * Rejects unauthenticated requests, arbitrary/malformed Authorization headers,
 * expired sessions, and unavailable auth provider states without trusting
 * client-supplied user identifiers or Bearer tokens.
 */
export async function resolveSyncAuth(request: NextRequest): Promise<SyncAuthResult> {
  // Neon Auth for this app operates exclusively via verified HttpOnly session cookies.
  // Any Authorization header (Bearer user IDs, raw JWTs, malformed schemes) is rejected
  // so client-supplied headers can never establish or override identity.
  if (request.headers.get("authorization") !== null) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  let sessionResponse: Awaited<ReturnType<typeof auth.getSession>>;
  try {
    sessionResponse = await auth.getSession();
  } catch {
    return {
      ok: false,
      status: 503,
      error: "Authentication service unavailable",
    };
  }

  const upstreamError = sessionResponse?.error as
    | { status?: number; code?: string }
    | null
    | undefined;
  if (upstreamError) {
    if (
      (typeof upstreamError.status === "number" && upstreamError.status >= 500) ||
      upstreamError.code === "NETWORK_ERROR" ||
      upstreamError.code === "NETWORK_TIMEOUT" ||
      upstreamError.code === "NETWORK_RESET" ||
      upstreamError.code === "NETWORK_TLS"
    ) {
      return {
        ok: false,
        status: 503,
        error: "Authentication service unavailable",
      };
    }
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const data = sessionResponse?.data;
  if (!data?.session || !data?.user?.id || typeof data.user.id !== "string") {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const verifiedUserId = data.user.id.trim();
  if (!verifiedUserId) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const expiresAtRaw = (data.session as { expiresAt?: unknown }).expiresAt;
  if (expiresAtRaw !== undefined && expiresAtRaw !== null) {
    const expiresAtMs =
      expiresAtRaw instanceof Date
        ? expiresAtRaw.getTime()
        : new Date(expiresAtRaw as string | number).getTime();
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
      return { ok: false, status: 401, error: "Unauthorized" };
    }
  }

  return { ok: true, userId: verifiedUserId };
}

export async function getAuthenticatedUserId(request: NextRequest): Promise<string | null> {
  const result = await resolveSyncAuth(request);
  return result.ok ? result.userId : null;
}

