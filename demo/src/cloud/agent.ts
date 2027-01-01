// The front desk agent: an MCP client with a connector credential from the (simulated) issuer. It
// calls POST /mcp like any other agent, so its scopes, approvals, limits and audit entries are real.
import type { OperationInputs, OperationName, OperationResults } from "@cloudmail/spec";
import type { AgentStep, AgentTask } from "../contract.ts";

type Answer<K extends OperationName> = K extends keyof OperationResults ? OperationResults[K] : unknown;

export type Mcp = (method: string, params: object) => Promise<Record<string, unknown>>;

export class Agent {
  readonly #mcp: Mcp;
  readonly #onStep: (step: AgentStep) => void;
  constructor(mcp: Mcp, onStep: (step: AgentStep) => void) { this.#mcp = mcp; this.#onStep = onStep; }

  async run(task: AgentTask): Promise<void> {
    await this.#mcp("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "front-desk-agent", version: "1" } });
    await TASKS[task](this);
  }

  /** Call one tool; reports the step and throws when the instance refuses it. */
  async call<K extends OperationName>(tool: K, input: OperationInputs[K], say: (result: Answer<K>) => string): Promise<Answer<K>> {
    const r = await this.#mcp("tools/call", { name: tool, arguments: input }) as { isError?: boolean; structuredContent: unknown };
    const failed = r.isError ? (r.structuredContent as { error: { message: string } }).error.message : null;
    this.#onStep({ tool, input: JSON.stringify(input), ok: !failed, result: failed ?? say(r.structuredContent as Answer<K>) });
    if (failed) throw new AgentStopped(failed);
    return r.structuredContent as Answer<K>;
  }
}

/** The instance refused a step, which is already in the log. */
export class AgentStopped extends Error {}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
const supportId = async (a: Agent) => (await a.call("list_mailboxes", {}, (r) => r.mailboxes.map((m) => m.name).join(", "))).mailboxes.find((m) => m.name === "Support")?.id;

const TOPICS: [RegExp, string][] = [[/refund|return|wrong|broken|damaged/i, "Needs a person"], [/order|delivery|shipping|track/i, "Orders"], [/book|service|repair|fitting/i, "Workshop"]];

const TASKS: Record<AgentTask, (a: Agent) => Promise<void>> = {
  async triage(a) {
    const mailbox = await supportId(a);
    const { threads } = await a.call("list_threads", { q: "in:inbox is:unread", ...(mailbox ? { mailbox } : {}), limit: 5 }, (r) => count(r.threads.length, "unread conversation"));
    for (const t of threads) {
      const label = TOPICS.find(([re]) => re.test(t.subject))?.[1] ?? "General questions";
      await a.call("modify_thread", { id: t.id, add_labels: [label] }, () => `labelled "${t.subject}"`);
    }
  },

  async answer(a) {
    const mailbox = await supportId(a);
    const { threads } = await a.call("list_threads", { q: "in:inbox", ...(mailbox ? { mailbox } : {}), limit: 20 }, (r) => count(r.threads.length, "conversation"));
    for (const t of threads) {
      const { messages } = await a.call("get_thread", { id: t.id }, (r) => `"${t.subject}", ${count(r.messages.length, "message")}`);
      const last = messages.at(-1);
      // Answered already, or an answer is waiting for approval.
      if (!last || last.direction !== "in" || messages.some((m) => m.direction === "out")) continue;
      await a.call("send_message", { in_reply_to: last.id, to: [last.from.address], subject: /^re:/i.test(last.subject) ? last.subject : `Re: ${last.subject}`, text: "Hello,\n\nThanks for writing to Harbor Lane Bikes. We've got your message, and someone from the workshop will confirm the details today.\n\nFront desk (automated assistant)", undo_seconds: 0 },
        (r) => (r.status === "held" ? "held: this is the first mail to that person, so the owner has to approve it" : "sent"));
      return;
    }
  },

  async rule(a) {
    const mailbox = await supportId(a);
    const made = await a.call("create_rule", { ...(mailbox ? { mailbox } : {}), rule: { name: "Star urgent repairs", match: { any: [{ subject: { contains: "urgent" } }, { body: { contains: "stranded" } }] }, actions: [{ label: "Urgent" }, { star: true }] } }, () => "saved as a draft");
    await a.call("review_rule", { id: made.id }, () => "reviewed");
    await a.call("set_rule_state", { id: made.id, state: "live" }, () => "held: only a person can turn on a rule an agent wrote");
  },
};
