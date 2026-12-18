import { OPERATION_BY_NAME } from "@cloudmail/spec";
import { describe, expect, it } from "vitest";
import { main, parseArgs } from "../src/cli.ts";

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
});
