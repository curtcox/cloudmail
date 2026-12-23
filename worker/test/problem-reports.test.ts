import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";

const setting = { topic: "@example/mail-reports", key: { kty: "EC", crv: "P-256", x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0" }, days: 30 };

/** What the sign-in page is told, before anyone signs in. */
async function told(PROBLEM_REPORTS?: string): Promise<unknown> {
  const r = await createApp().fetch(new Request("https://mail.example.com/auth/config"), { ...env, PROBLEM_REPORTS } as never, createExecutionContext());
  return ((await r.json()) as { problem_reports: unknown }).problem_reports;
}

describe("PROBLEM_REPORTS", () => {
  it("reaches the page signed out, when it is whole", async () => {
    expect(await told(JSON.stringify(setting))).toEqual(setting);
  });

  it("is off when missing or wrong, and never passes on a private key", async () => {
    expect(await told()).toBeNull();
    expect(await told("{")).toBeNull();
    expect(await told(JSON.stringify({ topic: setting.topic }))).toBeNull();
    expect(await told(JSON.stringify({ ...setting, key: { ...setting.key, d: setting.key.x } }))).toBeNull();
  });
});
