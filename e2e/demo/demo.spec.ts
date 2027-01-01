import { expect, test as base, type Page } from "@playwright/test";

/** Every test also checks that nothing leaves the browser and nothing fails unseen. */
const test = base.extend<{ quiet: void }>({
  quiet: [async ({ page, baseURL }, use) => {
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
    page.on("request", (r) => { if (/^https?:/.test(r.url()) && !r.url().startsWith(baseURL!)) problems.push(`requested ${r.url()}`); });
    await use();
    expect(problems).toEqual([]);
  }, { auto: true }],
});

const mail = (page: Page, subject: string) => page.locator(".threads li", { hasText: subject });
const panel = (page: Page) => page.getByRole("complementary", { name: "Demo panel" });
const openTab = (page: Page, name: string) => panel(page).getByRole("tab", { name }).click();

async function open(page: Page) {
  await page.goto("./");
  await expect(mail(page, "Bike fitting this week?")).toBeVisible();
}

async function sendIn(page: Page, preset: string) {
  await openTab(page, "Send in");
  await panel(page).getByLabel("Start from").selectOption(preset);
  await panel(page).getByRole("button", { name: "Send to cloudmail" }).click();
}

test("opens signed in as the owner, and every view loads", async ({ page }) => {
  await open(page);
  await expect(page.locator(".who").getByText("Avery Quinn")).toBeVisible();
  for (const link of await page.locator(".rail a").all()) {
    await link.click();
    await expect(page.locator(".main .loading")).toHaveCount(0);
    await expect(page.locator(".toast.error, [role=alert]")).toHaveCount(0);
    await expect(page.locator(".main")).not.toBeEmpty();
  }
});

test("mail sent in is delivered live, and rules and functions sort it", async ({ page }) => {
  await open(page);
  await sendIn(page, "Customer question");
  await expect(panel(page).getByText("Accepted for support@example.com.")).toBeVisible();
  await expect(mail(page, "Question about order HL-2104").getByText("Orders")).toBeVisible();
  await page.getByRole("link", { name: "Rules & functions" }).first().click();
  await expect(page.locator(".threads li", { hasText: "Order lookup" }).getByText("live")).toBeVisible();
});

test("the presets show what gets filtered, redacted and refused", async ({ page }) => {
  await open(page);
  await sendIn(page, "Blocked sender");
  await expect(panel(page).getByText(/Refused.*recipient policy/)).toBeVisible();
  await sendIn(page, "Unknown address");
  await expect(panel(page).getByText(/Refused.*No such recipient/)).toBeVisible();
  await sendIn(page, "Spoofed sender");
  await expect(mail(page, "Urgent: pay this today").getByText("Suspicious")).toBeVisible();
  await sendIn(page, "Card number");
  await mail(page, "My card for the repair").click();
  await expect(page.locator(".msg .plain")).toContainText("charge my card");
  await expect(page.locator(".msg .plain")).not.toContainText("4242 4242 4242");
  await sendIn(page, "Program attached");
  await page.locator(".rail").getByRole("link", { name: "Spam" }).click();
  await expect(mail(page, "Your parcel label").getByText("Quarantine")).toBeVisible();
});

test("a newsletter is filed away, and its pictures load only when asked for", async ({ page }) => {
  await open(page);
  await sendIn(page, "Newsletter with tracking images");
  await page.locator(".rail").getByRole("link", { name: "Newsletters" }).click();
  await mail(page, "New this spring").click();
  const body = page.frameLocator(".mailframe");
  await expect(body.getByRole("heading", { name: "New this spring" })).toBeVisible();
  await expect(body.locator("img")).not.toHaveAttribute("src", /./);
  await page.getByRole("button", { name: "Show images" }).click();
  await expect(body.locator("img")).toHaveAttribute("src", /^data:image\/bmp/);
  await expect.poll(() => body.locator("img").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
});

test("a reply goes out, can be read outside, and is answered", async ({ page }) => {
  await open(page);
  await mail(page, "Route for the club ride").click();
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await page.locator(".compose-win textarea").fill("Yes, pictures are fine.");
  await page.locator(".compose-win").getByRole("button", { name: "Send", exact: true }).click();
  await openTab(page, "Outside");
  const delivery = panel(page).locator("details", { hasText: "Yes, pictures are fine." });
  await expect(delivery).toBeVisible({ timeout: 20_000 });
  await delivery.locator("summary").first().click();
  await delivery.getByLabel(/^Reply as/).fill("Great, see you there!");
  await delivery.getByRole("button", { name: "Send reply" }).click();
  await expect(page.locator(".msg", { hasText: "Great, see you there!" })).toBeVisible();
  await expect(page.locator(".msg", { hasText: "This is the demo answering" })).toBeVisible();
});

test("the owner decides what the agent asked for, and can revoke it", async ({ page }) => {
  await open(page);
  await page.locator(".rail").getByRole("link", { name: /Approvals/ }).click();
  await expect(page.locator(".approval")).toHaveCount(2);
  await page.locator(".approval", { hasText: "noor@haddad.test" }).getByRole("button", { name: /Approve/ }).click();
  await expect(page.locator(".approval")).toHaveCount(1);
  await openTab(page, "Agent");
  await panel(page).getByRole("button", { name: "Answer a customer" }).click();
  await expect(panel(page).getByText(/^send_message held/)).toBeVisible();
  await panel(page).getByLabel(/Revoke/).check();
  await panel(page).getByRole("button", { name: "Write a rule" }).click();
  await expect(panel(page).locator(".demo-log .bad")).toContainText("revoked");
});

test("people see only what is theirs, and strangers need an invite", async ({ page }) => {
  await open(page);
  await openTab(page, "People");
  await panel(page).getByRole("button", { name: /Sam Rivera/ }).click();
  await expect(page.locator(".who").getByText("Sam Rivera")).toBeVisible();
  await expect(page.locator(".rail").getByText("Admin")).toHaveCount(0);
  await panel(page).getByRole("button", { name: /Avery Quinn/ }).click();
  await expect(page.locator(".who").getByText("Avery Quinn")).toBeVisible();
  await page.locator(".rail").getByRole("link", { name: "People" }).click();
  await page.getByPlaceholder("Name (optional)").fill("Robin");
  await page.getByRole("button", { name: "Create invite link" }).click();
  const link = await page.locator("input[readonly]").inputValue();

  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("link", { name: "Sign in with your device" }).click();
  const dialog = page.getByRole("dialog", { name: "devicebasedauth.org" });
  await dialog.getByRole("button", { name: "Approve as someone new" }).click();
  await expect(dialog.getByRole("alert")).toContainText("not a member");
  await dialog.getByRole("textbox").fill(link);
  await dialog.getByRole("button", { name: "Approve as someone new" }).click();
  await expect(page.locator(".who").getByText("Robin")).toBeVisible();
});

test("changes are kept across visits until the visitor starts over", async ({ page }) => {
  await open(page);
  const pitch = mail(page, "50% off our lead generation deal");
  await pitch.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Trash" }).click();
  await expect(pitch).toHaveCount(0);
  await page.reload();
  await expect(mail(page, "Bike fitting this week?")).toBeVisible();
  await expect(pitch).toHaveCount(0);
  await openTab(page, "People");
  page.on("dialog", (d) => void d.accept());
  await panel(page).getByRole("button", { name: "Start over" }).click();
  await expect(pitch).toBeVisible();
});

test("a second tab works on a copy of its own", async ({ page, context }) => {
  await open(page);
  const second = await context.newPage();
  await open(second);
  await openTab(second, "People");
  await expect(panel(second).getByText("They aren't kept in this tab")).toBeVisible();
});

test("fits a phone, with cloudmail's own menu and the panel", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await expect(panel(page)).toBeHidden();
  await page.getByRole("button", { name: "Demo panel" }).click();
  await panel(page).getByRole("link", { name: "Approvals" }).click();
  await expect(panel(page)).toBeHidden();
  await expect(page.locator(".approval")).toHaveCount(2);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.locator(".rail").getByRole("link", { name: "Drafts" }).click();
  await expect(page.locator(".rail")).toBeHidden();
  await expect(page.getByRole("heading", { name: "Drafts" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
