// Build RFC 5322 messages for sending and for the stored copy of sent mail.

export interface OutgoingMail {
  from: string;
  to: string[];
  cc: string[];
  replyTo?: string;
  subject: string;
  text: string;
  html?: string | null;
  messageId: string;
  inReplyTo?: string | null;
  references?: string[];
  date: number;
  attachments?: { filename: string; contentType: string; content: Uint8Array }[];
  headers?: Record<string, string>;
}

const enc = new TextEncoder();

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/.{76}/g, "$&\r\n");
}

/** RFC 2047 encoded word when the value is not printable ASCII. */
export function encodeHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${btoa(String.fromCharCode(...enc.encode(value)))}?=`;
}

/** Encode display names in an address list while keeping the addresses intact. */
export function encodeAddress(a: string): string {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(a);
  if (!m || !m[1]) return a.trim();
  const name = m[1].trim();
  return `${/^[\x20-\x7e]*$/.test(name) ? (/[",.:;@]/.test(name) ? JSON.stringify(name) : name) : encodeHeader(name)} <${m[2]}>`;
}

const boundary = () => `=_cm_${crypto.randomUUID().replace(/-/g, "")}`;

function part(contentType: string, body: Uint8Array, extra: string[] = []): string {
  return [`Content-Type: ${contentType}`, "Content-Transfer-Encoding: base64", ...extra, "", b64(body)].join("\r\n");
}

export function buildMime(m: OutgoingMail): string {
  const head: string[] = [
    `From: ${encodeAddress(m.from)}`,
    ...(m.to.length ? [`To: ${m.to.map(encodeAddress).join(", ")}`] : []),
    ...(m.cc.length ? [`Cc: ${m.cc.map(encodeAddress).join(", ")}`] : []),
    ...(m.replyTo ? [`Reply-To: ${encodeAddress(m.replyTo)}`] : []),
    `Subject: ${encodeHeader(m.subject)}`,
    `Date: ${new Date(m.date).toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${m.messageId}>`,
    ...(m.inReplyTo ? [`In-Reply-To: <${m.inReplyTo}>`] : []),
    ...(m.references?.length ? [`References: ${m.references.map((r) => `<${r}>`).join(" ")}`] : []),
    "MIME-Version: 1.0",
    ...Object.entries(m.headers ?? {}).map(([k, v]) => `${k}: ${encodeHeader(v)}`),
  ];
  const textPart = part("text/plain; charset=utf-8", enc.encode(m.text));
  let body: string;
  let bodyType: string;
  if (m.html) {
    const b = boundary();
    bodyType = `multipart/alternative; boundary="${b}"`;
    body = [`--${b}`, textPart, `--${b}`, part("text/html; charset=utf-8", enc.encode(m.html)), `--${b}--`, ""].join("\r\n");
  } else {
    bodyType = "text/plain; charset=utf-8";
    body = b64(enc.encode(m.text));
  }
  if (m.attachments?.length) {
    const b = boundary();
    const inner = m.html ? [`Content-Type: ${bodyType}`, "", body].join("\r\n") : textPart;
    const atts = m.attachments.map((a) => part(`${a.contentType}; name="${encodeHeader(a.filename)}"`, a.content, [`Content-Disposition: attachment; filename="${encodeHeader(a.filename)}"`]));
    return [...head, `Content-Type: multipart/mixed; boundary="${b}"`, "", `--${b}`, inner, ...atts.flatMap((x) => [`--${b}`, x]), `--${b}--`, ""].join("\r\n");
  }
  return [...head, `Content-Type: ${bodyType}`, ...(m.html ? [] : ["Content-Transfer-Encoding: base64"]), "", body].join("\r\n");
}

/** A Message-ID on the sending domain. */
export function newMessageId(fromAddress: string): string {
  const domain = fromAddress.slice(fromAddress.lastIndexOf("@") + 1).replace(/>.*$/, "") || "cloudmail.invalid";
  return `${crypto.randomUUID()}@${domain}`;
}
