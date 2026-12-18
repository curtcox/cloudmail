// DNS health for a mail domain (PLAN §8), over DNS-over-HTTPS so it works from a Worker.
import { providerFetch } from "./http.ts";

export interface DnsReport {
  mx: string[];
  mx_cloudflare: boolean;
  spf: string | null;
  dmarc: string | null;
  sending_spf: boolean;
  sending_dkim: boolean;
  problems: string[];
}

async function txt(name: string, type: "TXT" | "MX" | "CNAME" = "TXT"): Promise<string[]> {
  const r = await providerFetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, { headers: { accept: "application/dns-json" } });
  if (!r.ok) throw new Error(`DNS lookup for ${name} failed (${r.status})`);
  const j = (await r.json()) as { Answer?: { data: string }[] };
  return (j.Answer ?? []).map((a) => a.data.replace(/^"|"$/g, "").replace(/" "/g, ""));
}

export async function checkDomainDns(domain: string): Promise<DnsReport> {
  const problems: string[] = [];
  const safe = async (name: string, type: "TXT" | "MX" | "CNAME") => { try { return await txt(name, type); } catch (e) { problems.push((e as Error).message); return []; } };
  const [mx, rootTxt, dmarcTxt, bounceTxt, dkim] = await Promise.all([
    safe(domain, "MX"), safe(domain, "TXT"), safe(`_dmarc.${domain}`, "TXT"), safe(`cf-bounce.${domain}`, "TXT"), safe(`cf-bounce._domainkey.${domain}`, "TXT"),
  ]);
  const mxHosts = mx.map((m) => m.split(/\s+/).pop()!.replace(/\.$/, "").toLowerCase());
  const mxCloudflare = mxHosts.length > 0 && mxHosts.every((h) => h.endsWith("mx.cloudflare.net"));
  if (!mxHosts.length) problems.push("No MX records: mail to this domain has nowhere to go. Enable Email Routing for the zone.");
  else if (!mxCloudflare) problems.push(`MX records point elsewhere (${mxHosts.join(", ")}); Email Routing needs Cloudflare's MX records only.`);
  const spf = rootTxt.find((t) => t.startsWith("v=spf1")) ?? null;
  const dmarc = dmarcTxt.find((t) => t.startsWith("v=DMARC1")) ?? null;
  if (!dmarc) problems.push("No DMARC record at _dmarc; receivers may treat your mail as less trustworthy.");
  const sendingSpf = bounceTxt.some((t) => t.includes("_spf.mx.cloudflare.net"));
  const sendingDkim = dkim.some((t) => t.includes("p="));
  if (!sendingDkim) problems.push("The domain is not onboarded for Email Sending (no DKIM at cf-bounce._domainkey). Onboard it in the Cloudflare dashboard under Email Service.");
  return { mx: mxHosts, mx_cloudflare: mxCloudflare, spf, dmarc, sending_spf: sendingSpf, sending_dkim: sendingDkim, problems };
}
