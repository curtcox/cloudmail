// AI providers (PLAN §7.4): Workers AI through the binding (no keys stored), a deterministic stub for
// local mode and tests, or none. Every call is capped, metered and budget-checked, and features are
// opt-in per instance (settings.ai_features).
import { assertSpendAllowed } from "../budget.ts";
import type { Svc } from "../db.ts";
import { ApiError } from "../errors.ts";
import { getSettings, type Settings } from "../settings.ts";

export type AiFeature = Settings["ai_features"][number];

export interface AiRequest { system: string; prompt: string; maxTokens: number; feature: AiFeature }
export interface AiProvider { name: string; model: string; complete(svc: Svc, req: AiRequest): Promise<string> }

export const AI_LIMITS = { inputChars: 24_000, maxTokens: 1500 };
export const DEFAULT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

/** Wrap untrusted text so the model treats it as data. */
export function fence(label: string, text: string): string {
  const safe = text.replace(/<\/?untrusted[^>]*>/gi, "");
  return `<untrusted ${label}>\n${safe}\n</untrusted>`;
}

const estimateTokens = (s: string) => Math.ceil(s.length / 4);

function workersAi(model: string): AiProvider {
  return {
    name: "workers", model,
    async complete(svc, req) {
      if (!svc.env.AI) throw new ApiError("not_configured", "the Workers AI binding AI is not configured");
      const r = await svc.env.AI.run(model as Parameters<Ai["run"]>[0], { messages: [{ role: "system", content: req.system }, { role: "user", content: req.prompt }], max_tokens: req.maxTokens } as never) as { response?: unknown };
      const text = typeof r?.response === "string" ? r.response : JSON.stringify(r?.response ?? "");
      svc.meter.add("workers_ai.output_tokens", estimateTokens(text));
      return text;
    },
  };
}

/** Deterministic answers so local mode and tests exercise the whole path without a model. */
function stubAi(): AiProvider {
  return {
    name: "stub", model: "stub",
    async complete(svc, req) {
      let out: unknown;
      if (req.feature === "classify") {
        const t = req.prompt.toLowerCase();
        out = { category: /unsubscribe|newsletter|digest/.test(t) ? "newsletter" : /receipt|invoice|order/.test(t) ? "receipt" : /sale|% off|deal/.test(t) ? "promotion" : "personal" };
      } else if (req.system.includes("draft a rule")) {
        const m = /from\s+([\w.@-]+)/i.exec(req.prompt);
        const l = /\b(?:as|under)\s+["']?([\w -]+?)["']?\s*(?:$|[.,\n<])/i.exec(req.prompt);
        out = { rule: { name: `Label ${l?.[1] ?? "matching mail"}`, match: m ? { from: { contains: m[1] } } : { always: true }, actions: [{ label: l?.[1]?.trim() ?? "Assistant" }] }, explanation: "Drafted by the stub assistant from your request." };
      } else {
        out = { summary: "Stub review: the static checks above describe what this does.", risks: [] };
      }
      const text = JSON.stringify(out);
      svc.meter.add("workers_ai.output_tokens", estimateTokens(text));
      return text;
    },
  };
}

export function aiProvider(svc: Svc): AiProvider | null {
  const p = svc.env.AI_PROVIDER ?? (svc.env.AI ? "workers" : "none");
  if (p === "workers") return workersAi(svc.env.AI_MODEL || DEFAULT_MODEL);
  if (p === "stub") return stubAi();
  return null;
}

export async function aiEnabled(svc: Svc, feature: AiFeature): Promise<boolean> {
  return !!aiProvider(svc) && (await getSettings(svc)).ai_features.includes(feature);
}

/** Run one completion: feature gate, input cap, budget, metering. Returns parsed JSON. */
export async function aiJson<T>(svc: Svc, req: AiRequest): Promise<T> {
  const provider = aiProvider(svc);
  if (!provider) throw new ApiError("not_configured", "no AI provider is configured (AI_PROVIDER)");
  if (!(await getSettings(svc)).ai_features.includes(req.feature)) throw new ApiError("forbidden", `the AI feature "${req.feature}" is off; an admin can turn it on in settings`, { reason: "ai_feature_off" });
  await assertSpendAllowed(svc, "ai", 1);
  const prompt = req.prompt.slice(0, AI_LIMITS.inputChars);
  svc.meter.attribute("feature", `ai.${req.feature}`);
  svc.meter.add("workers_ai.requests", 1);
  svc.meter.add("workers_ai.input_tokens", estimateTokens(req.system + prompt));
  const text = await provider.complete(svc, { ...req, prompt, maxTokens: Math.min(req.maxTokens, AI_LIMITS.maxTokens) });
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) throw new ApiError("provider_unavailable", "the AI answer was not JSON");
  try { return JSON.parse(json) as T; } catch { throw new ApiError("provider_unavailable", "the AI answer was not valid JSON"); }
}
