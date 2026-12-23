// Problem reports (docs/security.md, "Problem reports"): where the people using an instance can send
// a report when something goes wrong. The topic and key belong to whoever runs the instance. There
// is no default: without a complete, valid setting there is no button and nothing is ever sent.
import { s, validate, type JsonSchema, type SchemaProblem } from "./schema.ts";

/** The only place reports are sent: what a page's connect-src has to allow. */
export const REPORTS_ORIGIN = "https://subetha.us";

export interface ProblemReports {
  /** A SubEtha topic of the operator's own, such as @you/mail-reports. */
  topic: string;
  /** The topic's public key; reports are encrypted to it before they leave the page. */
  key: { kty: "EC"; crv: "P-256"; x: string; y: string };
  /** How long the topic keeps a report, which people are told before they send one. */
  days: number;
}

// 32 bytes in base64url. Its last character holds four bits, so only sixteen are possible.
const coordinate = s.str({ pattern: "^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$", description: "A P-256 coordinate, base64url" });

export const PROBLEM_REPORTS_SCHEMA: JsonSchema = s.obj({
  topic: s.str({ pattern: "^@[a-z0-9]([a-z0-9-]{0,37}[a-z0-9])?/[A-Za-z0-9_-]{1,64}$", description: "The operator's own SubEtha topic, from `subetha reports init`" }),
  key: s.obj({ kty: s.enum(["EC"]), crv: s.enum(["P-256"]), x: coordinate, y: coordinate }, { description: "The topic's public key as a JWK. Never the private one: a `d` field is refused" }),
  days: s.int({ minimum: 1, maximum: 90, description: "The topic's retention_days, which people are told" }),
}, { description: "Where \"Report a problem\" sends reports. Off when missing" });

export const problemReportsProblems = (value: unknown): SchemaProblem[] => validate(PROBLEM_REPORTS_SCHEMA, value).problems;

/** The setting, from an object or the JSON of one, or null (off) unless every part of it is right. */
export function parseProblemReports(value: unknown): ProblemReports | null {
  let v = value;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { return null; } }
  if (problemReportsProblems(v).length) return null;
  const { topic, key, days } = v as ProblemReports;
  return { topic, key: { kty: key.kty, crv: key.crv, x: key.x, y: key.y }, days };
}
