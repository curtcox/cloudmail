// The embeddable UI on a stand-in host page: everything it loads must go through the transport.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { apiSignIn, ensureInstance, inject, subject } from "./helpers.ts";
import { reportsRelay } from "./reports-relay.ts";

const bundle = readFileSync(fileURLToPath(new URL("../../ui/dist-embed/cloudmail-ui.js", import.meta.url)), "utf8");

const HOST_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'";

const HOST_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Host</title>
<style>body { margin: 0 } .btn { background: hotpink !important } #mail { height: 100vh }</style></head>
<body><div id="mail"></div>
<script type="module" src="/e2e-assets/host.js"></script></body></html>`;

const hostScript = (problemReports?: unknown) => `import { mount } from "/e2e-assets/cloudmail-ui.js";
window.__paths = [];
mount(document.getElementById("mail"), {
  basePath: "/e2e-host",
  transport: (path, init) => { window.__paths.push(path); return fetch(path, { ...init, credentials: "same-origin" }); },
  problemReports: ${JSON.stringify(problemReports) ?? "undefined"},
});`;

/** The host serves its page for every path under its base path, and its scripts, as a gateway would. */
async function host(page: Page, { csp = HOST_CSP, problemReports }: { csp?: string; problemReports?: unknown } = {}) {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/e2e-host/**", (r) => r.fulfill({ contentType: "text/html", body: HOST_PAGE, headers: { "content-security-policy": csp } }));
  await page.route("**/e2e-assets/host.js", (r) => r.fulfill({ contentType: "text/javascript", body: hostScript(problemReports) }));
  await page.route("**/e2e-assets/cloudmail-ui.js", (r) => r.fulfill({ contentType: "text/javascript", body: bundle }));
  return errors;
}

const paths = (page: Page) => page.evaluate(() => (window as unknown as { __paths: string[] }).__paths);

test.beforeAll(async ({ request }) => { await ensureInstance(request); });

test("the embedded UI loads mail, attachments and live events through the transport", async ({ page, request }) => {
  const errors = await host(page);
  await apiSignIn(page.request);
  const s = subject("Embedded");
  await inject(request, { subject: s, text: "Notes attached.", attachment: { filename: "notes.txt", text: "These are the notes." } });

  await page.goto("/e2e-host/");
  await expect(page.getByRole("button", { name: /Compose/ })).toBeVisible();
  // The host's styles don't reach into the shadow root, and the host signs people in and out.
  await expect(page.getByRole("button", { name: /Compose/ })).not.toHaveCSS("background-color", "rgb(255, 105, 180)");
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);

  // Routes are paths under the base path, and a deep link loads on its own.
  await page.getByRole("option").filter({ hasText: s }).click();
  await expect(page).toHaveURL(/\/e2e-host\/m\/all\/t\/t_/);
  await page.reload();
  await expect(page.getByRole("heading", { name: s })).toBeVisible();

  // An attachment is fetched through the transport and saved as a blob.
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: /notes\.txt/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("notes.txt");
  expect(readFileSync(await file.path(), "utf8")).toContain("These are the notes.");

  // Live events are Server-Sent Events read with fetch, not a WebSocket.
  await expect.poll(async () => (await paths(page)).some((p) => p.startsWith("/v1/events?mailbox="))).toBe(true);
  await inject(request, { subject: subject("Live embedded") });
  await expect(page.getByText("New mail")).toBeVisible();

  const all = await paths(page);
  expect(all.length).toBeGreaterThan(5);
  expect(all.filter((p) => !p.startsWith("/v1/"))).toEqual([]);
  expect(errors).toEqual([]);
});

test("on a phone the embedded UI's side menu stays inside its element", async ({ page }) => {
  await host(page);
  await apiSignIn(page.request);
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto("/e2e-host/");
  const rail = page.getByRole("navigation", { name: "Mail" });
  await page.addStyleTag({ content: "#mail { margin-top: 100px; height: 600px !important }" });
  await page.getByRole("button", { name: "Menu" }).click();
  expect((await rail.boundingBox())!.y).toBeGreaterThanOrEqual(100);
  await rail.getByRole("link", { name: "Drafts" }).click();
  await expect(page).toHaveURL(/\/e2e-host\/drafts/);
  await expect(rail).toBeHidden();
});

test("the embedded UI has no sign-in screen", async ({ page }) => {
  await host(page);
  await page.goto("/e2e-host/");
  await expect(page.getByText("Mail isn't available here right now.")).toBeVisible();
  await expect(page.getByPlaceholder("alice")).toHaveCount(0);
  expect((await paths(page)).filter((p) => !p.startsWith("/v1/"))).toEqual([]);
});

const report = (page: Page) => page.getByRole("button", { name: "Report a problem" });

test("a host that sets no topic gets no report button, whatever fails", async ({ page, context }) => {
  const relay = await reportsRelay(context);
  const errors = await host(page);
  await page.goto("/e2e-host/");
  await expect(page.getByText("Mail isn't available here right now.")).toBeVisible();
  await expect(report(page)).toHaveCount(0);
  expect(relay.requests).toEqual([]);
  expect(errors.filter((e) => /Content Security Policy/.test(e))).toEqual([]);
});

test("a host that sets a topic needs only one more connect-src for reports", async ({ page, context }) => {
  const relay = await reportsRelay(context);
  const errors = await host(page, { csp: HOST_CSP.replace("connect-src 'self'", "connect-src 'self' https://subetha.us"), problemReports: relay.setting });
  await page.goto("/e2e-host/m/all/q/plantedsearch");
  // The host page's own errors are not the mail UI's to report.
  await page.evaluate(() => { setTimeout(() => { throw new Error("Plantedhosterror"); }, 0); });
  await report(page).click();
  expect(relay.requests).toEqual([]);
  await page.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByRole("dialog").filter({ hasText: "Report sent" })).toBeVisible();
  expect(relay.reports).toHaveLength(1);
  expect(relay.reports[0]).not.toMatch(/planted|e2e-host/i);
  expect(JSON.parse(relay.reports[0]!)).toMatchObject({ page: "/signed-out", errors: [] });
  expect(errors.filter((e) => /Content Security Policy/.test(e))).toEqual([]);
});

test("under a host CSP that blocks SubEtha, the person can still copy or save the report", async ({ page, context }) => {
  const relay = await reportsRelay(context);
  await host(page, { problemReports: relay.setting });
  await page.goto("/e2e-host/");
  await report(page).click();
  await page.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByRole("status").filter({ hasText: "copy or save it instead" })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save as a file" }).click();
  expect((await download).suggestedFilename()).toMatch(/^problem-report-R-.*\.json$/);
  expect(relay.requests).toEqual([]);
});
