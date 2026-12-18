import { expect, test } from "@playwright/test";
import { api, apiSignIn, captured, ensureInstance, inject, signIn, subject } from "./helpers.ts";

test.beforeAll(async ({ request }) => { await ensureInstance(request); });
// Each test gets its own API request context; sign it in as the owner.
test.beforeEach(async ({ request }) => { await apiSignIn(request); });

test("new mail arrives live, opens, and a reply is sent", async ({ page, request }) => {
  await signIn(page);
  const s = subject("Lunch");
  await inject(request, { subject: s, text: "Are you free on Thursday?" });

  // No reload: the WebSocket tells the open page.
  await expect(page.getByText("New mail")).toBeVisible();
  const row = page.getByRole("option").filter({ hasText: s });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByRole("heading", { name: s })).toBeVisible();
  await expect(page.getByText("Are you free on Thursday?")).toBeVisible();

  await page.getByRole("button", { name: "Reply", exact: true }).click();
  const compose = page.getByRole("dialog", { name: "Compose" });
  await expect(compose.locator("#compose-to")).toHaveValue(/pat@sender\.test/);
  // The reply opens with the cursor above the quoted message.
  await expect(compose.getByLabel("Message")).toBeFocused();
  await compose.getByLabel("Message").pressSequentially("Thursday works. ");
  await compose.getByRole("button", { name: "Send" }).click();
  await expect(compose).toBeHidden();

  // After the undo window, local mode captures the message instead of sending it.
  await expect.poll(async () => (await captured(request)).map((c) => c.meta.subject), { timeout: 20_000 }).toContain(`Re: ${s}`);
  const sent = (await captured(request)).find((c) => c.meta.subject === `Re: ${s}`)!;
  expect(sent.meta).toMatchObject({ to: "pat@sender.test", from: "owner@example.test" });
  const raw = await (await request.get(`/dev/${sent.key.replace(/^capture\//, "outbox/")}`)).text();
  expect(raw).toMatch(/In-Reply-To: <.+@sender\.test>/);
  const body = raw.slice(raw.search(/\r?\n\r?\n/)).trim();
  const text = /Content-Transfer-Encoding: base64/i.test(raw) ? Buffer.from(body, "base64").toString("utf8") : body;
  expect(text).toMatch(/^Thursday works\. \n/);
  expect(text).toContain("> Are you free on Thursday?");
});

test("search, archive and the views follow the URL", async ({ page, request }) => {
  const invoice = subject("Invoice");
  const other = subject("Newsletter");
  await inject(request, { subject: invoice, text: "Total due: 42" });
  await inject(request, { subject: other, text: "This week's news" });
  await signIn(page);
  await expect(page.getByRole("option").filter({ hasText: invoice })).toBeVisible();

  const search = page.getByRole("searchbox", { name: "Search mail" });
  await search.fill(`subject:"${invoice}"`);
  await search.press("Enter");
  await expect(page).toHaveURL(/#\/m\/all\/q\/subject/);
  await expect(page.getByRole("option").filter({ hasText: invoice })).toBeVisible();
  await expect(page.getByRole("option").filter({ hasText: other })).toHaveCount(0);

  // Archive from the list; it leaves the inbox but stays in All mail.
  await page.getByRole("option").filter({ hasText: invoice }).getByRole("checkbox", { name: "Select" }).check();
  await page.getByRole("button", { name: /^Archive/ }).click();
  await page.getByRole("link", { name: /^Inbox/ }).click();
  await expect(page.getByRole("option").filter({ hasText: other })).toBeVisible();
  await expect(page.getByRole("option").filter({ hasText: invoice })).toHaveCount(0);
  await page.getByRole("link", { name: "All mail" }).click();
  await expect(page.getByRole("option").filter({ hasText: invoice })).toBeVisible();

  // A reload lands on the same view.
  await page.reload();
  await expect(page.getByRole("option").filter({ hasText: invoice })).toBeVisible();
  const { body } = await api<{ messages: { subject: string }[] }>(request, "GET", `/v1/messages?q=${encodeURIComponent(`in:inbox subject:"${invoice}"`)}`);
  expect(body.messages).toHaveLength(0);
});

test("a person without a role sees no admin pages", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await signIn(page, "member-e2e");
  await expect(page.getByRole("heading", { name: "Admin" })).toHaveCount(0);
  await page.goto("/#/admin/settings");
  await expect(page.getByText("Admins only.")).toBeVisible();
  await context.close();
});

test("admins change settings through the same operations", async ({ page, request }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/#\/admin\/settings/);
  const box = page.getByRole("checkbox", { name: /card numbers/i }).first();
  await box.check();
  await expect.poll(async () => (await api<{ redact_cards: boolean }>(request, "GET", "/v1/admin/settings")).body.redact_cards).toBe(true);
  const s = subject("Receipt");
  await inject(request, { subject: s, text: "Charged 4111 1111 1111 1111 today." });
  await page.getByRole("link", { name: /^Inbox/ }).click();
  await page.getByRole("option").filter({ hasText: s }).click();
  await expect(page.getByText("Charged [card ••••1111] today.")).toBeVisible();
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("checkbox", { name: /card numbers/i }).first().uncheck();
  await expect.poll(async () => (await api<{ redact_cards: boolean }>(request, "GET", "/v1/admin/settings")).body.redact_cards).toBe(false);
});
