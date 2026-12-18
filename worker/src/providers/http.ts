// One place outbound provider calls go through, so tests can stand in for Cloudflare, SubEtha and DNS.
export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

let override: Fetcher | null = null;

export function providerFetch(input: string, init?: RequestInit): Promise<Response> {
  return override ? override(input, init) : fetch(input, init);
}

export function setProviderFetchForTests(f: Fetcher | null) { override = f; }
