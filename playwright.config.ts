import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 45_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:3105",
    channel: "chrome",
    headless: true,
    trace: "off",
  },
  webServer: {
    command: "node tests/e2e/e2e-harness.mjs",
    url: "http://localhost:3105/login",
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
