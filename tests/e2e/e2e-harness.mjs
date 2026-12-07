import http from "node:http";
import { spawn } from "node:child_process";
import path from "node:path";

const AUTH_PORT = 3106;
const NEXT_PORT = 3105;
const VALID_SESSION_TOKEN = "playwright-e2e-valid-session-token";
const TEST_USER_ID = "00000000-0000-4000-8000-00000000e2e1";

function buildSessionPayload() {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 60 * 1000);
  return {
    session: {
      id: "e2e-session-id",
      userId: TEST_USER_ID,
      token: VALID_SESSION_TOKEN,
      expiresAt: expiresAt.toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    },
    user: {
      id: TEST_USER_ID,
      email: "beta-tester@avera.local",
      name: "AVERA Beta Tester",
      image: null,
      emailVerified: true,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    },
  };
}

const authServer = http.createServer((req, res) => {
  const url = req.url || "/";
  const cookieHeader = req.headers.cookie || "";

  res.setHeader("Content-Type", "application/json");

  if (url.includes("/get-session")) {
    if (cookieHeader.includes(VALID_SESSION_TOKEN)) {
      res.writeHead(200);
      res.end(JSON.stringify(buildSessionPayload()));
    } else {
      res.writeHead(200);
      res.end(JSON.stringify({ session: null, user: null }));
    }
    return;
  }

  if (url.includes("/sign-out")) {
    res.writeHead(200);
    res.end(JSON.stringify({ success: true }));
    return;
  }

  res.writeHead(200);
  res.end(JSON.stringify({ ok: true }));
});

authServer.listen(AUTH_PORT, "127.0.0.1", () => {
  const nextBin = path.resolve(process.cwd(), "node_modules/next/dist/bin/next");
  const childEnv = {
    ...process.env,
    NODE_ENV: "production",
    NEON_AUTH_BASE_URL: `http://127.0.0.1:${AUTH_PORT}`,
    NEON_AUTH_COOKIE_SECRET: "playwright-e2e-test-cookie-secret-minimum-32-chars",
    DATABASE_URL: "postgresql://e2e_disabled:e2e@127.0.0.1:1/e2e_disabled",
    DATABASE_URL_UNPOOLED: "postgresql://e2e_disabled:e2e@127.0.0.1:1/e2e_disabled",
    NEXT_PUBLIC_CLOUD_SYNC_ENABLED: "true",
    NEON_BRANCH: "e2e-local",
  };

  const nextProc = spawn(process.execPath, [nextBin, "start", "-p", String(NEXT_PORT)], {
    stdio: "inherit",
    env: childEnv,
  });

  const shutdown = () => {
    try {
      nextProc.kill("SIGTERM");
    } catch {}
    try {
      authServer.close();
    } catch {}
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  nextProc.on("exit", (code) => {
    try {
      authServer.close();
    } catch {}
    process.exit(code ?? 0);
  });
});
