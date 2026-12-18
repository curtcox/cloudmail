import { describe, expect, it } from "vitest";
import { href, parse, type Route } from "../src/router.ts";
import { replyInit } from "../src/reply.ts";

describe("router", () => {
  it("round-trips every kind of route", () => {
    const routes: Route[] = [
      { view: "mail", mailbox: "all", q: "", thread: null },
      { view: "mail", mailbox: "mb_1", q: 'label:"Kids / School" is:unread', thread: null },
      { view: "mail", mailbox: "mb_1", q: "", thread: "t_9" },
      { view: "drafts" }, { view: "outbox" }, { view: "approvals" },
      { view: "rules", id: null }, { view: "rules", id: "r_1" },
      { view: "admin", tab: "costs" },
    ];
    for (const r of routes) expect(parse(href(r))).toEqual(r);
  });
  it("falls back to the inbox", () => {
    expect(parse("")).toEqual({ view: "mail", mailbox: "all", q: "", thread: null });
    expect(parse("#/nonsense")).toEqual({ view: "mail", mailbox: "all", q: "", thread: null });
  });
});

describe("reply", () => {
  const m = { id: "m1", mailbox_id: "mb", direction: "in", from: { address: "ann@x.test", name: "Ann" }, to: ["me@mine.test", "Bob <bob@x.test>"], cc: ["ANN@x.test", "carol@x.test", "Carol <carol@x.test>"], reply_to: null, subject: "Plans", date: 0, text: "hi\nthere" };
  it("replies to the sender and quotes", () => {
    const r = replyInit(m, "reply", ["me@mine.test"]);
    expect(r).toMatchObject({ to: ["ann@x.test"], cc: [], subject: "Re: Plans", in_reply_to: "m1" });
    expect(r.text).toContain("> hi\n> there");
  });
  it("reply all drops me, the sender and duplicates", () => {
    expect(replyInit(m, "all", ["me@mine.test"]).cc).toEqual(["Bob <bob@x.test>", "carol@x.test"]);
  });
  it("honours Reply-To and doesn't stack prefixes", () => {
    expect(replyInit({ ...m, reply_to: "list@x.test", subject: "RE: Plans" }, "reply", []).to).toEqual(["list@x.test"]);
    expect(replyInit({ ...m, subject: "RE: Plans" }, "reply", []).subject).toBe("RE: Plans");
  });
  it("replying to my own message goes to its recipients", () => {
    expect(replyInit({ ...m, direction: "out" }, "reply", []).to).toEqual(m.to);
  });
  it("forwards with the original's header block", () => {
    const f = replyInit(m, "forward", []);
    expect(f).toMatchObject({ subject: "Fwd: Plans", forward_of: "m1" });
    expect(f.text).toContain("From: Ann <ann@x.test>");
  });
});
