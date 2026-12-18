import { defineConfig, devices } from "@playwright/test";

// End-to-end tests against wrangler dev in local mode (PLAN §13): the built UI, the Worker, D1,
// R2, queues and Durable Objects as Miniflare runs them. `pnpm e2e` from the repository root.
// E2E_CHANNEL=chrome uses an installed Chrome instead of Playwright's Chromium.
const port = Number(process.env.E2E_PORT ?? 8799);

export default defineConfig({
  testDir: "tests",
  // One server and one database: tests share them, so they run one at a time.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${port}`,
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"],
    ...(process.env.E2E_CHANNEL ? { channel: process.env.E2E_CHANNEL } : {}),
  },
  webServer: {
    command: "bash scripts/serve.sh",
    url: `http://localhost:${port}/health`,
    env: { E2E_PORT: String(port) },
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
