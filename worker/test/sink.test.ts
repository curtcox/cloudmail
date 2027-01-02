// The event sink (PLAN §5.1): audit entries and mailbox events, with ids, never message bodies.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { SinkRecord } from "@cloudmail/spec";
import { audit } from "../src/audit.ts";
import { makeSvc } from "../src/db.ts";
import { publishEvent } from "../src/events.ts";
import { runTask } from "../src/tasks.ts";
import { deliver, eml, seed } from "./helpers.ts";

function withSink(kind: "service" | "queue", fail = false) {
  const got: SinkRecord[] = [];
  const EVENTS = kind === "service"
    ? { async record(batch: SinkRecord[]) { if (fail) throw new Error("down"); got.push(...batch); } }
    : { async sendBatch(msgs: { body: SinkRecord }[]) { if (fail) throw new Error("down"); got.push(...msgs.map((m) => m.body)); } };
  return { got, svc: makeSvc({ ...env, EVENTS, EVENTS_KIND: kind } as never, () => {}) };
}

describe("event sink", () => {
  it("receives audit entries with deduplication ids", async () => {
    const { got, svc } = withSink("service");
    await audit(svc, null, "test.thing", "t_1", { n: 1 });
    await audit(svc, null, "test.thing", "t_2");
    expect(got).toHaveLength(2);
    expect(got[0]).toMatchObject({ kind: "audit", action: "test.thing", target: "t_1", actor: "system", detail: { n: 1 } });
    expect(got[0]!.id).toMatch(/^aud_\d+$/);
    expect(got[0]!.id).not.toBe(got[1]!.id);
  });

  it("receives mailbox events through a queue, without message bodies", async () => {
    await seed();
    const { got, svc } = withSink("queue");
    await publishEvent(svc, { kind: "event", event: { type: "rule.paused", mailbox: "mb_1", rule_id: "ru_1", reason: "spike" } });
    expect(got).toEqual([{ id: expect.stringMatching(/^ev_/), kind: "event", at: expect.any(Number), type: "rule.paused", mailbox: "mb_1", data: { rule_id: "ru_1", reason: "spike" } }]);
    // A delivered message's event names it but carries no body.
    got.length = 0;
    const secret = "the secret body text";
    await deliver(eml({ subject: "Sinked", text: secret }).raw);
    const { got: got2, svc: svc2 } = withSink("queue");
    const rows = await svc2.db.all<{ id: string }>("SELECT id FROM messages");
    expect(rows.length).toBe(1);
    await publishEvent(svc2, { kind: "event", event: { type: "message.received", mailbox: "mb_x", message_id: rows[0]!.id, subject: "Sinked" } });
    expect(JSON.stringify(got2)).not.toContain(secret);
  });

  it("sends EVENTS_KEY beside a batch to a service, and never to a queue", async () => {
    const got: unknown[][] = [];
    const service = { async record(...args: unknown[]) { got.push(args); } };
    await audit(makeSvc({ ...env, EVENTS: service, EVENTS_KIND: "service", EVENTS_KEY: "the-events-key" } as never, () => {}), null, "test.keyed");
    await audit(makeSvc({ ...env, EVENTS: service, EVENTS_KIND: "service" } as never, () => {}), null, "test.keyless");
    expect(got.map(([, key]) => key)).toEqual(["the-events-key", undefined]);
    const sent: unknown[] = [];
    await audit(makeSvc({ ...env, EVENTS: { async sendBatch(m: unknown) { sent.push(m); } }, EVENTS_KIND: "queue", EVENTS_KEY: "the-events-key" } as never, () => {}), null, "test.queue");
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent)).not.toContain("the-events-key");
  });

  it("does nothing without a binding, and retries a failed delivery", async () => {
    const plain = makeSvc(env as never, () => {});
    await audit(plain, null, "test.none");
    const { svc } = withSink("service", true);
    await expect(runTask(svc, { kind: "sink", records: [{ id: "aud_1", kind: "audit", at: 1, actor: "system", credential_id: null, action: "x", target: "", detail: {} }] })).rejects.toThrow(/sink/);
  });
});
