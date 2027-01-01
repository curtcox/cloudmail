// Stands in for Workers AI. The Worker builds its real prompts and checks the answers; only the
// model is replaced, by a few patterns that cover the requests people are likely to try.
import type { Rule } from "@cloudmail/spec";

const untrusted = (prompt: string) => /<untrusted[^>]*>\n([\s\S]*)\n<\/untrusted>/.exec(prompt)?.[1] ?? prompt;

const CATEGORIES: [RegExp, string][] = [
  [/wire transfer|gift card|verify your account|prize/i, "spam"],
  [/unsubscribe|newsletter|digest/i, "newsletter"],
  [/% off|sale|deal/i, "promotion"],
  [/invoice|payment|balance due/i, "finance"],
  [/receipt|order/i, "receipt"],
  [/meeting|project|schedule/i, "work"],
];

function draftRule(request: string): { rule: Rule; explanation: string } {
  const quoted = [...request.matchAll(/["“']([^"”']+)["”']/g)].map((m) => m[1]!);
  const from = /\bfrom\s+(?:anyone at\s+)?([\w.+@-]+\.[a-z]{2,}|[\w-]+)/i.exec(request)?.[1];
  const about = /\b(?:about|mentioning|containing|with)\s+["“']?([\w -]+?)["”']?(?=\s*(?:,|\.|$|\band\b|\bas\b|\bto\b|\bin\b|\bshould\b))/i.exec(request)?.[1]?.trim();
  const NAME = String.raw`["“']?([\w &-]+?)["”']?(?=\s*(?:,|\.|$|\band\b|\bfrom\b))`;
  const label = ["\\b(?:as|under|into)\\s+", "\\b(?:label|tag)\\s+(?:it|them)\\s+", "\\blabel(?:led)?\\s+(?=[\"“'])"].map((lead) => new RegExp(lead + NAME, "i").exec(request)?.[1]?.trim()).find(Boolean);
  const word = about ?? quoted.find((q) => q !== label);
  const hides = /\b(archive|skip|out of (?:my|the) inbox)\b/i.test(request);
  const matchers = [
    ...(from ? [{ from: from.includes(".") && !from.includes("@") ? { domain: from } : { contains: from } }] : []),
    ...(word ? [{ any: [{ subject: { contains: word } }, { body: { contains: word } }] }] : []),
    ...(hides ? [{ known_contact: false }] : []),
  ];
  const actions: Rule["actions"] = [
    { label: label || (word ?? from ?? "Sorted").replace(/^./, (c) => c.toUpperCase()) },
    ...(hides ? [{ archive: true as const }] : []),
    ...(/\bstar\b/i.test(request) ? [{ star: true as const }] : []),
  ];
  const name = `Sort mail ${from ? `from ${from}` : word ? `about ${word}` : "like this"}`;
  return {
    rule: { name, match: matchers.length ? { all: matchers } : { always: true }, actions },
    explanation: matchers.length ? "Simulated assistant: drafted from the sender, words and actions in your request." : "Simulated assistant: it couldn't tell which mail you mean, so this matches everything. Try \"label mail from example.org as Partners\".",
  };
}

/** The Ai binding's run(), answering the three prompts the Worker sends. */
export const localAi = {
  async run(_model: string, { messages }: { messages: { role: string; content: string }[] }): Promise<{ response: string }> {
    const system = messages[0]!.content, text = untrusted(messages[1]!.content);
    const answer = system.startsWith("Classify") ? { category: CATEGORIES.find(([re]) => re.test(text))?.[1] ?? "personal" }
      : system.startsWith("You draft a rule") ? draftRule(text)
        : { summary: "Simulated AI review: it does what the description above says and nothing else. A real instance would put a model's own reading of it here.", risks: [] };
    return { response: JSON.stringify(answer) };
  },
};
