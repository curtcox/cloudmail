import { OPERATION_BY_NAME } from "@cloudmail/spec";
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, parseArgs } from "../src/cli.ts";
import { parseJsonc, REPO_ROOT } from "../src/instance.ts";

const op = (n: string) => OPERATION_BY_NAME.get(n)!;

describe("cli", () => {
  it("parses flags by schema type", () => {
    expect(parseArgs(op("send_message"), ["--to", "a@x.test,b@x.test", "--subject", "Hi", "--undo-seconds", "0", "--dry-run"])).toEqual({ input: { to: ["a@x.test", "b@x.test"], subject: "Hi", undo_seconds: 0 }, dryRun: true });
    expect(parseArgs(op("get_message"), ["m_1"]).input).toEqual({ id: "m_1" });
    expect(parseArgs(op("modify_messages"), ["--ids", "m_1", "--archive", "--star=false"]).input).toEqual({ ids: ["m_1"], archive: true, star: false });
    expect(() => parseArgs(op("whoami"), ["--nope", "1"])).toThrow(/no option --nope/);
  });

  it("calls the instance with auth and prints JSON", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    let out = "";
    const code = await main(["search_messages", "--q", "is:unread"], {
      env: { CLOUDMAIL_URL: "https://mail.test", CLOUDMAIL_TOKEN: "tok" },
      stdout: (s) => { out += s; }, stderr: () => {},
      fetch: (async (url: string, init: RequestInit) => { seen.push({ url, init }); return new Response(JSON.stringify({ messages: [] }), { headers: { "content-type": "application/json" } }); }) as typeof fetch,
    });
    expect(code).toBe(0);
    expect(seen[0]!.url).toBe("https://mail.test/v1/messages?q=is%3Aunread");
    expect((seen[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect(JSON.parse(out)).toEqual({ messages: [] });
  });

  it("prints typed errors", async () => {
    let err = "";
    const code = await main(["whoami"], { env: {}, stdout: () => {}, stderr: (s) => { err += s; }, fetch: (async () => new Response(JSON.stringify({ error: { code: "unauthorized", message: "sign in" } }), { status: 401, headers: { "content-type": "application/json" } })) as unknown as typeof fetch });
    expect(code).toBe(3);
    expect(err).toBe("unauthorized: sign in\n");
  });

  it("renders an instance file's environment to a Wrangler config", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cloudmail-render-"));
    let out = "", err = "";
    const io = { env: {}, stdout: (s: string) => { out += s; }, stderr: (s: string) => { err += s; } };
    expect(await main(["instance", "check", join(REPO_ROOT, "examples/instance.example.json")], io)).toBe(0);
    expect(out).toContain("production, staging");
    out = "";
    expect(await main(["instance", "render", join(REPO_ROOT, "examples/instance.example.json"), "--env", "staging", "--out", dir], io)).toBe(0);
    expect(out.trim()).toBe(join(dir, "wrangler.jsonc"));
    const config = parseJsonc(readFileSync(join(dir, "wrangler.jsonc"), "utf8")) as { name: string; main: string; vars: Record<string, string> };
    expect(config).toMatchObject({ name: "cloudmail-staging", vars: { ENVIRONMENT: "staging", EMAIL_PROVIDER: "capture" } });
    expect(join(dir, config.main)).toBe(join(REPO_ROOT, "worker/src/index.ts"));
    expect(await main(["instance", "render", join(REPO_ROOT, "examples/instance.example.json"), "--env", "nope", "--out", dir], io)).toBe(1);
    expect(err).toContain("no environment nope");
  });

  it("reads JSON with comments", () => {
    expect(parseJsonc('// a\n{ "a": "x // not a comment", /* b */ "b": [1, 2,], }')).toEqual({ a: "x // not a comment", b: [1, 2] });
  });
});
