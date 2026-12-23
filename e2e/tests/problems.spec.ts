// "Report a problem": works signed out, holds no mail, sends nothing before Send, and isn't there
// unless the operator set a topic.
import { expect, test, type Page } from "@playwright/test";
import { apiSignIn, ensureInstance, inject, signIn, subject } from "./helpers.ts";
import { reportsRelay } from "./reports-relay.ts";

/** This instance as if its operator had set PROBLEM_REPORTS (worker/test covers the variable itself). */
async function setTopic(page: Page, setting: unknown) {
  await page.route("**/auth/config", async (route) => {
    const r = await route.fetch();
    await route.fulfill({ response: r, json: { ...(await r.json()), problem_reports: setting } });
  });
}
const button = (page: Page) => page.getByRole("button", { name: "Report a problem" });

test.beforeAll(async ({ request }) => { await ensureInstance(request); });

test("there is no button without a topic", async ({ page, context }) => {
  const relay = await reportsRelay(context);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(button(page)).toHaveCount(0);
  await signIn(page);
  await page.evaluate(() => { setTimeout(() => { throw new Error("planted"); }, 0); });
  await page.route("**/v1/drafts*", (r) => r.fulfill({ status: 500, json: { error: { code: "internal", message: "x" } } }));
  await page.getByRole("link", { name: "Drafts" }).click();
  await expect(page.locator(".toast.error")).toBeVisible();
  await expect(button(page)).toHaveCount(0);
  await expect(page.getByText("Would you like to report it?")).toHaveCount(0);
  expect(relay.requests).toEqual([]);
});

test("the button fits a phone's header, by the same name", async ({ page, context }) => {
  await setTopic(page, (await reportsRelay(context)).setting);
  await apiSignIn(page.request);
  await page.setViewportSize({ width: 375, height: 700 });
  await page.goto("/");
  await expect(button(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("a signed-out person reads the report, then sends exactly that", async ({ page, context }) => {
  const relay = await reportsRelay(context);
  await setTopic(page, relay.setting);
  await page.goto("/");
  await button(page).click();
  const dialog = page.getByRole("dialog", { name: "Report a problem" });
  await expect(dialog).toContainText("Nothing has been sent yet");
  await expect(dialog).toContainText("deleted after 14 days");
  // Keys typed in the dialog are not the mail UI's shortcuts, and the note is in what is shown.
  await dialog.getByLabel("What went wrong?").fill("I can't sign in");
  const shown = await dialog.getByLabel("What will be sent").textContent();
  expect(shown).toContain("I can't sign in");
  expect(relay.requests).toEqual([]);
  await dialog.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByRole("dialog")).toContainText("Report sent");
  expect(relay.reports).toEqual([shown]);
  const report = JSON.parse(relay.reports[0]!);
  expect(report).toMatchObject({ app: "cloudmail", page: "/signed-out" });
  expect(report.requests).toContainEqual(expect.objectContaining({ path: "/v1/me", status: 401, code: "unauthorized" }));
});

test("no address, subject, body, attachment, search or secret is in a report", async ({ page, context, request }) => {
  const relay = await reportsRelay(context);
  await setTopic(page, relay.setting);
  const s = subject("Plantedsubject");
  await inject(request, { subject: s, from: "Quentin Plantedname <quentin@plantedsender.test>", text: "Plantedbody of the letter.", attachment: { filename: "plantedfile.txt", text: "Plantedattachment" } });
  await apiSignIn(page.request);
  await page.goto("/");
  await page.getByRole("option").filter({ hasText: s }).click();
  await expect(page.getByRole("heading", { name: s })).toBeVisible();
  await page.getByRole("searchbox").fill("from:quentin@plantedsender.test plantedsearch");
  await page.getByRole("searchbox").press("Enter");
  await expect(page).toHaveURL(/plantedsearch/);

  // A draft that the service fails to save, and errors that quote mail and credentials.
  await page.route("**/v1/drafts*", (r) => r.fulfill({ status: 500, json: { error: { code: "internal", message: "could not save Plantedservermessage for victim@plantedrecipient.test" } } }));
  await page.getByRole("button", { name: /Compose/ }).click();
  await page.locator("#compose-to").fill("victim@plantedrecipient.test");
  await page.getByPlaceholder("Subject").fill("Plantedcomposed");
  const cookie = (await context.cookies())[0]!.value;
  await page.evaluate((secret) => {
    setTimeout(() => { JSON.parse("Plantedquote from the letter"); }, 0);
    setTimeout(() => { throw new TypeError(`Bearer ${secret} for owner@example.test`); }, 0);
    void Promise.reject(new Error("Plantedrejection\n    at Plantedframe (https://x.test/plantedfile.js:1:1)"));
  }, cookie);

  // The failure is offered, accepting only opens the dialog, and the report is what is on screen.
  await expect(page.getByText("Would you like to report it?")).toBeVisible();
  await expect.poll(() => page.evaluate(() => performance.getEntriesByType("resource").some((r) => r.name.includes("/v1/drafts")))).toBe(true);
  await page.getByRole("button", { name: "Report it…" }).click();
  const shown = await page.getByLabel("What will be sent").textContent();
  expect(relay.requests).toEqual([]);
  await page.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByRole("dialog").filter({ hasText: "Report sent" })).toBeVisible();

  expect(relay.reports).toEqual([shown]);
  const text = relay.reports[0]!, report = JSON.parse(text);
  expect(text).not.toMatch(/planted|quentin|victim|owner@|@example\.test/i);
  expect(text).not.toContain(cookie);
  expect(text).not.toMatch(/\b(?:t|m|mb|d|u)_[a-z0-9]{6,}/i);
  // What is left is useful: the steps, the failed operation, and where the errors were.
  expect(report.steps.map((x: { what: string }) => x.what)).toEqual(expect.arrayContaining(["view", "signed in", "compose"]));
  expect(report.requests).toContainEqual(expect.objectContaining({ method: "POST", path: "/v1/drafts", status: 500, code: "internal" }));
  expect(report.errors.map((e: { name: string }) => e.name).sort()).toEqual(["Error", "SyntaxError", "TypeError"]);
});
