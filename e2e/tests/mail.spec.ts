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

test("on a phone the side menu opens over the page and gets out of the way", async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 320, height: 640 });
  const menu = page.getByRole("button", { name: "Menu" });
  const rail = page.getByRole("navigation", { name: "Mail" });
  await expect(rail).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect((await page.getByRole("searchbox").boundingBox())!.width).toBeGreaterThan(100);

  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await rail.getByRole("link", { name: "Audit log" }).click();
  await expect(page).toHaveURL(/#\/admin\/audit/);
  await expect(rail).toBeHidden();

  // The page already shown is still a choice; Escape and a tap beside the menu close it too.
  await menu.click();
  await rail.getByRole("link", { name: "Audit log" }).click();
  await expect(rail).toBeHidden();
  await menu.click();
  await page.keyboard.press("Escape");
  await expect(rail).toBeHidden();
  await expect(menu).toBeFocused();
  await menu.click();
  await page.mouse.click(310, 400);
  await expect(rail).toBeHidden();

  // Turned sideways, there is room for both, and the page can be used again.
  await menu.click();
  await page.setViewportSize({ width: 900, height: 420 });
  await expect(menu).toBeHidden();
  await expect(rail).toBeVisible();
  await expect(page.locator("main")).not.toHaveAttribute("inert");
});

test("on a phone each conversation has its sender above its subject", async ({ page, request }) => {
  const s = subject("Stacked");
  await inject(request, { subject: s, from: "Somebody With Quite A Long Name Indeed <long@sender.test>" });
  await signIn(page);
  await page.setViewportSize({ width: 320, height: 640 });
  const row = page.getByRole("option").filter({ hasText: s });
  const [who, what, time, star] = await Promise.all([".who", ".what", "time", ".star"].map(async (part) => (await row.locator(part).boundingBox())!));
  expect(who!.y + who!.height).toBeLessThanOrEqual(what!.y);
  expect(who!.x).toBe(what!.x);
  expect(who!.x + who!.width).toBeLessThanOrEqual(time!.x);
  expect(what!.width).toBeGreaterThan(180);
  expect(star!.x + star!.width).toBeLessThanOrEqual(320);
  // The star and the box still act on the conversation without opening it.
  await row.getByRole("button", { name: "Star" }).click();
  await expect(row.getByRole("button", { name: "Unstar" })).toBeVisible();
  await row.getByRole("checkbox").check();
  await expect(row).toBeVisible();

  await page.goto("/#/rules");
  const add = (await page.getByRole("button", { name: "New", exact: true }).boundingBox())!;
  expect(add.x + add.width).toBeLessThanOrEqual(320);
});

test("on a phone labels give way to the subject", async ({ page, request }) => {
  const short = subject("Lunch");
  const long = subject("Plans for lunch with everyone from the workshop on Saturday");
  for (const s of [short, long]) {
    await inject(request, { subject: s });
    const find = async () => (await api<{ threads: { id: string }[] }>(request, "GET", `/v1/threads?q=${encodeURIComponent(s)}`)).body.threads;
    await expect.poll(async () => (await find()).length).toBe(1);
    const add_labels = ["Waiting for an answer from a supplier", "Needs a second pair of eyes", "Later"];
    expect((await api(request, "POST", `/v1/threads/${(await find())[0]!.id}/modify`, { add_labels })).status).toBe(200);
  }
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 700 });
  const measure = async (s: string) => {
    const row = page.getByRole("option").filter({ hasText: s });
    await expect(row.locator(".chip")).toHaveCount(3);
    const [what, title, labels] = await Promise.all([".what", "b", ".labels"].map(async (part) => (await row.locator(part).boundingBox())!));
    expect(labels!.x).toBeGreaterThanOrEqual(title!.x + title!.width);
    expect(labels!.x + labels!.width).toBeLessThanOrEqual(what!.x + what!.width + 1);
    return { whole: await row.locator("b").evaluate((b) => b.scrollWidth <= b.clientWidth), labels: labels!.width };
  };
  // A subject that fits is whole, and one that doesn't leaves the labels only their 4em.
  expect((await measure(short)).whole).toBe(true);
  expect((await measure(long)).labels).toBeCloseTo(56, 0);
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

test("admin menus list the spec's values and send the one picked", async ({ page, request }) => {
  await signIn(page);
  await page.goto("/#/admin/filters");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Add", exact: true }) });
  const [action, match] = [form.locator("select").nth(0), form.locator("select").nth(1)];
  await expect(action).toHaveValue("block");
  await expect(match).toHaveValue("domain");
  expect(await match.locator("option").allTextContents()).toEqual(["address", "domain", "ip"]);
  await action.selectOption("allow");
  await match.selectOption("ip");
  await form.getByRole("textbox").fill("203.0.113.7");
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("cell", { name: "203.0.113.7" })).toBeVisible();
  const { body } = await api<{ filters: { action: string; match: string; value: string }[] }>(request, "GET", "/v1/admin/filters");
  expect(body.filters).toContainEqual(expect.objectContaining({ action: "allow", match: "ip", value: "203.0.113.7" }));

  await page.goto("/#/admin/users");
  const invite = page.locator("form").filter({ has: page.getByRole("button", { name: "Create invite link" }) });
  await expect(invite.locator("select").first()).toHaveValue("member");
  await invite.locator("select").first().selectOption("admin");
  await invite.getByRole("button", { name: "Create invite link" }).click();
  await expect(page.getByText(/Pending invites: unnamed \(admin/)).toBeVisible();
});

test("a view that can't be loaded says so, and loads when tried again", async ({ page, request }) => {
  await signIn(page);
  const s = subject("Still here");
  await inject(request, { subject: s, text: "Not lost." });
  const down = (path: string) => page.route((u) => u.pathname === path, (r) => r.fulfill({ status: 503, json: { error: { code: "internal", message: "Try later." } } }));
  const alert = page.getByRole("alert").filter({ hasText: "couldn't be loaded" });

  await down("/v1/threads");
  await page.reload();
  await expect(alert).toBeVisible();
  await expect(page.getByText("Nothing in your inbox.")).toHaveCount(0);
  await page.unrouteAll();
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("option").filter({ hasText: s })).toBeVisible();

  await down("/v1/admin/audit");
  await page.goto("/#/admin/audit");
  await expect(alert).toBeVisible();
  await page.unrouteAll();
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();

  // Before signing in is even possible: the instance's own configuration.
  await down("/auth/config");
  await page.reload();
  await expect(alert).toBeVisible();
  await page.unrouteAll();
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();
});
