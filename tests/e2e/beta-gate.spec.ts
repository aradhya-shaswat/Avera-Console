import { test, expect, type BrowserContext, type Page } from "@playwright/test";

const BASE_URL = "http://localhost:3105";
const E2E_SESSION_TOKEN = "playwright-e2e-valid-session-token";
const E2E_USER_ID = "00000000-0000-4000-8000-00000000e2e1";

function trackRuntimeErrors(page: Page): { pageErrors: string[]; consoleErrors: string[] } {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });

  return { pageErrors, consoleErrors };
}

async function authenticateBrowser(context: BrowserContext, page: Page): Promise<void> {
  const nowIso = new Date().toISOString();

  await context.addCookies([
    {
      name: "__Secure-neon-auth.session_token",
      value: E2E_SESSION_TOKEN,
      domain: "localhost",
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
    },
  ]);

  await page.route("**/api/profile", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: E2E_USER_ID,
          email: "beta-tester@avera.local",
          name: "AVERA Beta Tester",
          image: null,
        },
        profile: {
          id: "00000000-0000-4000-8000-00000000e2e2",
          userId: E2E_USER_ID,
          email: "beta-tester@avera.local",
          fullName: "AVERA Beta Tester",
          username: "avera_beta",
          avatarUrl: null,
          age: 28,
          weightKg: 72,
          maxHr: 188,
          sleepGoalHours: 8,
          onboardingCompleted: true,
          onboardingStep: 3,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      }),
    });
  });

  await page.route("**/api/sync**", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          status: "connected",
          branch: "e2e-local",
          user: { id: E2E_USER_ID, externalId: E2E_USER_ID },
          summaries: [],
          serverTime: Date.now(),
        }),
      });
      return;
    }
    await route.continue();
  });
}

test.describe("AVERA Console Phase 5 Release Gate (E2E)", () => {
  test("1. Login page loads cleanly without errors", async ({ page }) => {
    const errors = trackRuntimeErrors(page);

    await page.goto("/login", { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole("button", { name: /google/i })).toBeVisible();

    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  });

  test("2. Unauthenticated user navigating to dashboard redirects to /login", async ({ page }) => {
    const errors = trackRuntimeErrors(page);

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.waitForURL(/\/login/);
    await expect(page).toHaveURL(/\/login/);

    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  });

  test("3. Unauthenticated GET and POST /api/sync return HTTP 401", async ({ request }) => {
    const getRes = await request.get(`${BASE_URL}/api/sync`);
    expect(getRes.status()).toBe(401);

    const postRes = await request.post(`${BASE_URL}/api/sync`, {
      data: {
        deviceId: "AVERA-V2-1ADA",
        entities: [],
      },
    });
    expect(postRes.status()).toBe(401);
  });

  test("4. Forged Authorization Bearer header to /api/sync returns HTTP 401", async ({ request }) => {
    const getForged = await request.get(`${BASE_URL}/api/sync`, {
      headers: {
        Authorization: `Bearer ${E2E_USER_ID}`,
      },
    });
    expect(getForged.status()).toBe(401);

    const postForged = await request.post(`${BASE_URL}/api/sync`, {
      headers: {
        Authorization: `Bearer ${E2E_USER_ID}`,
      },
      data: {
        deviceId: "AVERA-V2-1ADA",
        entities: [],
      },
    });
    expect(postForged.status()).toBe(401);
  });

  test("5, 7, 10. Authenticated dashboard routes load cleanly with honest empty state and zero errors", async ({
    context,
    page,
  }) => {
    const errors = trackRuntimeErrors(page);
    await authenticateBrowser(context, page);

    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
    await expect(
      page.getByText(/No hardware telemetry recorded yet/i)
    ).toBeVisible();

    await page.goto("/recovery", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Recovery", exact: true })).toBeVisible();
    await expect(page.getByText(/No Recovery Data Recorded/i)).toBeVisible();

    await page.goto("/sleep", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Sleep", exact: true })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "No Sleep Sessions Recorded" })
    ).toBeVisible();

    await page.goto("/activity", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Activity", exact: true })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "No Activity Data Recorded" })
    ).toBeVisible();

    await page.goto("/vitals", { waitUntil: "networkidle" });
    await expect(
      page.getByRole("heading", { name: "Vitals & Biometrics", exact: true })
    ).toBeVisible();
    await expect(page.getByText(/No device connected/i)).toBeVisible();

    await page.goto("/devices", { waitUntil: "networkidle" });
    await expect(
      page.getByRole("heading", { name: "Hardware & Adapters", exact: true })
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /Pair Band \(BLE\)/i })).toBeVisible();

    await page.goto("/lab", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "AVERA Lab", exact: true })).toBeVisible();

    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  });

  test("6. Settings tabs render with zero fabricated metrics", async ({ context, page }) => {
    const errors = trackRuntimeErrors(page);
    await authenticateBrowser(context, page);

    await page.goto("/settings", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();

    await expect(page.getByRole("heading", { name: "Athlete Profile" })).toBeVisible();

    await page.getByRole("button", { name: /Baselines/i }).click();
    await expect(page.getByText("Personal Baselines")).toBeVisible();

    await page.getByRole("button", { name: /Appearance/i }).click();
    await expect(page.getByText("Libre Caslon Display")).toBeVisible();

    await page.getByRole("button", { name: /Data & Export/i }).click();
    await expect(page.getByText("Total Exportable Records")).toBeVisible();
    await expect(page.getByText("0 HR · 0 SpO₂ · 0 Temp")).toBeVisible();
    await expect(page.getByText("No persisted records")).toBeVisible();

    await page.getByRole("button", { name: /Cloud Sync/i }).click();
    await expect(page.getByText("Cloud Synchronization")).toBeVisible();
    await expect(page.getByText("All clear")).toBeVisible();

    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  });

  test("8 & 9. Simulator mode visibly marks UI as simulated and cannot upload to /api/sync", async ({
    context,
    page,
  }) => {
    const errors = trackRuntimeErrors(page);
    await authenticateBrowser(context, page);

    await page.goto("/devices", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /Launch Simulator/i }).click();

    await expect(
      page.getByRole("button", { name: /Turn Off \/ Disconnect/i })
    ).toBeVisible();

    await page.waitForTimeout(1200);

    // Navigate using client-side sidebar link so in-memory DeviceManager keeps Simulator connected
    await page.getByRole("link", { name: "Vitals" }).click();
    await expect(
      page.getByRole("heading", { name: "Vitals & Biometrics", exact: true })
    ).toBeVisible();
    await expect(page.getByText("SIM", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Simulated Stream", { exact: true })).toBeVisible();

    await page.getByRole("link", { name: "Overview" }).click();
    await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
    await expect(page.getByText("SIM", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Simulator stream active/i)).toBeVisible();

    const simEntityId = "00000000-0000-4000-8000-00000000a101";
    const syncRes = await context.request.post(`${BASE_URL}/api/sync`, {
      data: {
        deviceId: "AVERA-ARM-01",
        entities: [
          {
            type: "heart_rate",
            entityId: simEntityId,
            localVersion: 1,
            data: {
              id: simEntityId,
              deviceId: "AVERA-ARM-01",
              bpm: 72,
              confidence: 0.95,
              quality: "excellent",
              source: "simulator",
              timestamp: Date.now(),
            },
          },
        ],
      },
    });

    expect(syncRes.status()).toBe(200);
    const syncBody = await syncRes.json();
    expect(syncBody.accepted).toEqual([]);
    expect(syncBody.rejected).toHaveLength(1);
    expect(syncBody.rejected[0].entityId).toBe(simEntityId);
    expect(syncBody.rejected[0].reason).toMatch(/simulator/i);

    await page.getByRole("link", { name: "Devices" }).click();
    await page.getByRole("button", { name: /Turn Off \/ Disconnect/i }).click();

    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  });

  test("11. New account onboarding flow completes cleanly without /auth/callback loop and fits 390px mobile viewport", async ({
    context,
    page,
  }) => {
    const errors = trackRuntimeErrors(page);
    await page.setViewportSize({ width: 390, height: 844 });

    await page.goto("/login", { waitUntil: "networkidle" });
    await page.waitForTimeout(400);

    const nowIso = new Date().toISOString();
    let storedProfile = {
      id: "00000000-0000-4000-8000-00000000e2e3",
      userId: E2E_USER_ID,
      email: "a.radhyashaswat005@gmail.com",
      fullName: "Arsh Test - 2",
      username: "arshtest2",
      avatarUrl: null as string | null,
      age: 28,
      weightKg: 72,
      maxHr: 188,
      sleepGoalHours: 8,
      onboardingCompleted: false,
      onboardingStep: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const userPayload = {
      id: E2E_USER_ID,
      email: "a.radhyashaswat005@gmail.com",
      name: "Arsh Test - 2",
      emailVerified: true,
      image: null,
    };

    await context.addCookies([
      {
        name: "__Secure-neon-auth.session_token",
        value: E2E_SESSION_TOKEN,
        domain: "localhost",
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
      },
    ]);

    await page.route("**/api/profile/check-username**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ valid: true, available: true, message: "Handle is available" }),
      });
    });

    await page.route("**/api/profile", async (route) => {
      if (route.request().method() === "PATCH") {
        const updates = JSON.parse(route.request().postData() || "{}");
        storedProfile = { ...storedProfile, ...updates, updatedAt: new Date().toISOString() };
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ profile: storedProfile }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ user: userPayload, profile: storedProfile }),
      });
    });

    await page.route("**/api/sync**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          status: "connected",
          branch: "e2e-local",
          user: { id: E2E_USER_ID, externalId: E2E_USER_ID },
          summaries: [],
          serverTime: Date.now(),
        }),
      });
    });

    await page.goto("/auth/callback", { waitUntil: "networkidle" });
    await page.waitForURL(/\/onboarding/);

    await expect(page.getByText("Onboarding")).toBeVisible();
    await expect(page.getByText("Verified Email")).toBeVisible();
    const step1Overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(step1Overflow).toBe(false);

    const cardBox = await page.locator("div.max-w-xl").first().boundingBox();
    expect(cardBox).not.toBeNull();
    const leftGap = cardBox!.x;
    const rightGap = 390 - (cardBox!.x + cardBox!.width);
    const topGap = cardBox!.y;
    const bottomGap = 844 - (cardBox!.y + cardBox!.height);
    expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(2);
    expect(Math.abs(topGap - bottomGap)).toBeLessThanOrEqual(2);

    await page.getByRole("button", { name: /Continue/i }).click();
    await expect(page.getByText("Max Heart Rate")).toBeVisible();

    await page.getByRole("button", { name: /Continue/i }).click();
    await expect(page.getByText("Account Email")).toBeVisible();

    const verifiedBadgeBox = await page.getByText("Verified", { exact: true }).boundingBox();
    expect(verifiedBadgeBox).not.toBeNull();
    expect(verifiedBadgeBox!.x + verifiedBadgeBox!.width).toBeLessThanOrEqual(390);
    const step3Overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(step3Overflow).toBe(false);

    await page.getByRole("button", { name: /Complete Setup/i }).click();
    await page.waitForURL((url) => url.pathname === "/");
    await page.waitForTimeout(800);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByText(/Recovery Index/i)).toBeVisible();

    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  });

  test("12. Mobile Lab renders strictly one graph at a time with zero overlap and mobile routes fit cleanly", async ({
    context,
    page,
  }) => {
    const errors = trackRuntimeErrors(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await authenticateBrowser(context, page);

    await page.goto("/lab", { waitUntil: "networkidle" });

    await expect(page.getByRole("button", { name: "Side-by-Side" })).toBeHidden();
    await expect(page.getByRole("button", { name: "PPG" })).toBeVisible();
    await expect(page.getByRole("button", { name: "ADXL345" })).toBeVisible();

    expect(await page.locator("canvas").count()).toBe(1);
    const ppgCanvasBox = await page.locator("canvas").first().boundingBox();
    const pulseBox = await page.getByText("Pulse", { exact: true }).boundingBox();
    expect(ppgCanvasBox).not.toBeNull();
    expect(pulseBox).not.toBeNull();
    expect(ppgCanvasBox!.y + ppgCanvasBox!.height).toBeLessThanOrEqual(pulseBox!.y);

    await page.getByRole("button", { name: "ADXL345" }).click();
    expect(await page.locator("canvas").count()).toBe(1);
    const accelCanvasBox = await page.locator("canvas").first().boundingBox();
    const pulseBoxAfter = await page.getByText("Pulse", { exact: true }).boundingBox();
    expect(accelCanvasBox).not.toBeNull();
    expect(pulseBoxAfter).not.toBeNull();
    expect(accelCanvasBox!.y + accelCanvasBox!.height).toBeLessThanOrEqual(pulseBoxAfter!.y);

    for (const route of ["/", "/recovery", "/sleep", "/activity", "/vitals", "/devices", "/settings", "/lab"]) {
      await page.goto(route, { waitUntil: "networkidle" });
      const overflows = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      expect(overflows, `Horizontal overflow on mobile route ${route}`).toBe(false);
    }

    expect(errors.pageErrors).toEqual([]);
    expect(errors.consoleErrors).toEqual([]);
  });
});
