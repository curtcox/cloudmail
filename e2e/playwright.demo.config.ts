import { defineConfig, devices } from "@playwright/test";

// The built demo (demo/), served under a project path as GitHub Pages does. `pnpm e2e:demo` from the
// repository root. Each test gets a browser of its own, so each starts with the sample data.
const port = Number(process.env.E2E_DEMO_PORT ?? 8798);

export default defineConfig({
  testDir: "demo",
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${port}/cloudmail/`,
    // No trace: recording one runs a script in every frame, and the sandbox around a message reports
    // that as a blocked script, which the tests would count as a problem of the demo's.
    screenshot: "only-on-failure",
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    ...(process.env.E2E_CHANNEL ? { channel: process.env.E2E_CHANNEL } : {}),
  },
  webServer: {
    command: `pnpm --filter @cloudmail/demo exec vite preview --base /cloudmail/ --port ${port} --strictPort`,
    url: `http://localhost:${port}/cloudmail/`,
    reuseExistingServer: false,
    stderr: "pipe",
  },
});
