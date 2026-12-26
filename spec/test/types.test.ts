// Types only: `pnpm typecheck` fails when an input stops being checked against its schema. Each
// expected error is an error itself if the line under it compiles.
import { describe, expect, it } from "vitest";
import { createClient, s, validate, type Infer, type OperationInputs } from "../src/index.ts";

const client = createClient({ baseUrl: "https://mail.example.com", fetch: async () => Response.json({}) });

describe("operation types", () => {
  it("derives a value's type from its schema", () => {
    const schema = s.obj({ id: s.str(), "size?": s.int(), "tags?": s.arr(s.enum(["a", "b"])) });
    const ok: Infer<typeof schema> = { id: "x", tags: ["a"] };
    expect(validate(schema, ok).problems).toEqual([]);
    // @ts-expect-error tags holds only "a" and "b"
    const bad: Infer<typeof schema> = { id: "x", tags: ["c"] };
    expect(validate(schema, bad).problems).toHaveLength(1);
    // @ts-expect-error id is required
    const missing: Infer<typeof schema> = { size: 1 };
    expect(validate(schema, missing).problems).toHaveLength(1);
  });

  it("checks what a client is called with", async () => {
    const limit: OperationInputs["set_limit"] = { level: "global", direction: "outbound", per_minute: 1, per_day: 1 };
    await client.call("set_limit", limit, { dryRun: true });
    await client.call("whoami");
    // @ts-expect-error no such field
    await client.call("list_threads", { query: "x" });
    // @ts-expect-error id is required
    await client.call("get_thread", {});
    // @ts-expect-error no such operation
    await expect(client.call("get_threads")).rejects.toThrow("unknown operation");
    const atRunTime: string = "get_thread";
    await client.call(atRunTime, { id: "t" });
  });
});
