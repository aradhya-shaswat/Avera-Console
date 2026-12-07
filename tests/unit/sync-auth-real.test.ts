import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHmac } from "node:crypto";
import type { NextRequest } from "next/server";

function signHs256Jwt(payload: Record<string, unknown>, secret: string): string {
  const b64u = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");
  const head = b64u({ alg: "HS256", typ: "JWT" });
  const body = b64u(payload);
  const sig = createHmac("sha256", secret)
    .update(`${head}.${body}`)
    .digest("base64url");
  return `${head}.${body}.${sig}`;
}

const requestHeadersState = {
  headers: new Headers(),
};

vi.mock("@neon/auth/next/server", async () => {
  const sdk = await import("@neon/auth/server");
  return {
    createNeonAuth: (config: {
      baseUrl: string;
      cookies: { secret: string; sessionDataTtl?: number };
    }) =>
      sdk.createAuthServer({
        baseUrl: config.baseUrl,
        cookieSecret: config.cookies.secret,
        sessionDataTtl: config.cookies.sessionDataTtl,
        context: async () => ({
          getCookies: () => sdk.extractNeonAuthCookies(requestHeadersState.headers),
          setCookie: () => {},
          getHeader: (name: string) => requestHeadersState.headers.get(name),
          getOrigin: () => requestHeadersState.headers.get("origin") ?? "",
          getFramework: () => "nextjs",
        }),
      }),
  };
});

function buildRequest(options: {
  url?: string;
  headers?: Record<string, string>;
} = {}): NextRequest {
  const url = new URL(options.url ?? "http://localhost:3000/api/sync");
  const headers = new Headers(options.headers ?? {});
  requestHeadersState.headers = headers;

  return {
    headers,
    nextUrl: url,
    url: url.toString(),
  } as unknown as NextRequest;
}

describe("Real Neon Auth Session Verification (sync-auth + @neon/auth)", () => {
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.resetModules();
    requestHeadersState.headers = new Headers();
    process.env.NEON_AUTH_BASE_URL = "https://auth.example.test";
    process.env.NEON_AUTH_COOKIE_SECRET = "test-cookie-secret-must-be-at-least-32-chars!!";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("rejects requests without authentication cookies without calling upstream", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ session: null, user: null }), { status: 200 })
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const { resolveSyncAuth } = await import("@/lib/sync/sync-auth");
    const req = buildRequest();
    const result = await resolveSyncAuth(req);

    expect(result).toEqual({ ok: false, status: 401, error: "Unauthorized" });
  });

  it("rejects arbitrary Bearer tokens even when upstream/cache could respond", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as typeof fetch;

    const { resolveSyncAuth } = await import("@/lib/sync/sync-auth");
    const req = buildRequest({
      headers: { authorization: "Bearer arbitrary-token-123" },
    });
    const result = await resolveSyncAuth(req);

    expect(result).toEqual({ ok: false, status: 401, error: "Unauthorized" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects Bearer tokens containing another user's ID and malformed Authorization headers", async () => {
    globalThis.fetch = vi.fn() as typeof fetch;
    const { resolveSyncAuth } = await import("@/lib/sync/sync-auth");

    for (const authHeader of [
      "Bearer victim-user-999",
      "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.bad.sig",
      "Basic dXNlcjpwYXNz",
      "Bearer",
      "NotAScheme",
    ]) {
      const req = buildRequest({ headers: { authorization: authHeader } });
      expect(await resolveSyncAuth(req)).toEqual({
        ok: false,
        status: 401,
        error: "Unauthorized",
      });
    }
  });

  it("rejects forged/invalid session_data JWT cookies when upstream denies session", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 })
    ) as typeof fetch;

    const { resolveSyncAuth } = await import("@/lib/sync/sync-auth");
    const req = buildRequest({
      headers: {
        cookie:
          "__Secure-neon-auth.session_token=bad-token; __Secure-neon-auth.local.session_data=eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyIjp7ImlkIjoidmljdGltIn19.invalidsig",
      },
    });

    const result = await resolveSyncAuth(req);
    expect(result).toEqual({ ok: false, status: 401, error: "Unauthorized" });
  });

  it("rejects expired sessions returned by upstream Neon Auth", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const now = new Date(Date.now() - 120_000).toISOString();
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          session: { id: "s-1", expiresAt: past, createdAt: now, updatedAt: now },
          user: { id: "user-real-1", createdAt: now, updatedAt: now, email: "u@example.com" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    ) as typeof fetch;

    const { resolveSyncAuth } = await import("@/lib/sync/sync-auth");
    const req = buildRequest({
      headers: { cookie: "__Secure-neon-auth.session_token=tok-1" },
    });

    expect(await resolveSyncAuth(req)).toEqual({
      ok: false,
      status: 401,
      error: "Unauthorized",
    });
  });

  it("accepts a valid authenticated session verified by upstream Neon Auth", async () => {
    const future = new Date(Date.now() + 300_000).toISOString();
    const now = new Date().toISOString();
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          session: { id: "s-valid", expiresAt: future, createdAt: now, updatedAt: now },
          user: { id: "user-real-1", createdAt: now, updatedAt: now, email: "u@example.com" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    ) as typeof fetch;

    const { resolveSyncAuth } = await import("@/lib/sync/sync-auth");
    const req = buildRequest({
      headers: { cookie: "__Secure-neon-auth.session_token=valid-session-tok" },
    });

    expect(await resolveSyncAuth(req)).toEqual({
      ok: true,
      userId: "user-real-1",
    });
  });

  it("validates HS256 signed session_data JWT cookies locally and rejects expired JWTs", async () => {
    const secret = process.env.NEON_AUTH_COOKIE_SECRET!;
    const nowSec = Math.floor(Date.now() / 1000);
    const nowIso = new Date().toISOString();

    const validJwt = signHs256Jwt(
      {
        iat: nowSec,
        exp: nowSec + 300,
        sub: "user-jwt-1",
        session: {
          id: "s-jwt",
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        user: {
          id: "user-jwt-1",
          email: "jwt@example.com",
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      },
      secret
    );

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ session: null, user: null }), { status: 401 })
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const { resolveSyncAuth } = await import("@/lib/sync/sync-auth");
    const validReq = buildRequest({
      headers: {
        cookie: `__Secure-neon-auth.session_token=tok; __Secure-neon-auth.local.session_data=${validJwt}`,
      },
    });
    expect(await resolveSyncAuth(validReq)).toEqual({
      ok: true,
      userId: "user-jwt-1",
    });
    // Verified locally via jose.jwtVerify without calling upstream
    expect(fetchMock).not.toHaveBeenCalled();

    const expiredJwt = signHs256Jwt(
      {
        iat: nowSec - 600,
        exp: nowSec - 60,
        sub: "user-jwt-1",
        session: {
          id: "s-jwt-exp",
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        user: {
          id: "user-jwt-1",
          email: "jwt@example.com",
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      },
      secret
    );
    const expiredReq = buildRequest({
      headers: {
        cookie: `__Secure-neon-auth.session_token=tok; __Secure-neon-auth.local.session_data=${expiredJwt}`,
      },
    });
    expect(await resolveSyncAuth(expiredReq)).toEqual({
      ok: false,
      status: 401,
      error: "Unauthorized",
    });
  });

  it("fails closed with 503 when upstream Neon Auth provider is unavailable", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(
      Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })
    ) as typeof fetch;

    const { resolveSyncAuth } = await import("@/lib/sync/sync-auth");
    const req = buildRequest({
      headers: { cookie: "__Secure-neon-auth.session_token=valid-session-tok" },
    });

    expect(await resolveSyncAuth(req)).toEqual({
      ok: false,
      status: 503,
      error: "Authentication service unavailable",
    });
  });
});
