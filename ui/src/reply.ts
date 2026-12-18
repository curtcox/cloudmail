// Reply, reply-all and forward drafts from a message. Pure, so it can be tested.
export interface ReplySource { id: string; mailbox_id: string; direction: string; from: { address: string; name: string }; to: string[]; cc: string[]; reply_to: string | null; subject: string; date: number; text: string }

const bare = (a: string) => (/<([^>]+)>/.exec(a)?.[1] ?? a).trim().toLowerCase();

function quote(m: ReplySource) {
  return `\n\nOn ${new Date(m.date).toUTCString()}, ${m.from.name || m.from.address} wrote:\n${m.text.split("\n").map((l) => `> ${l}`).join("\n")}`;
}

export function replyInit(m: ReplySource, mode: "reply" | "all" | "forward", myAddresses: string[]) {
  if (mode === "forward") {
    return {
      subject: /^fwd?:/i.test(m.subject) ? m.subject : `Fwd: ${m.subject}`,
      text: `\n\n---------- Forwarded message ----------\nFrom: ${m.from.name ? `${m.from.name} <${m.from.address}>` : m.from.address}\nDate: ${new Date(m.date).toUTCString()}\nSubject: ${m.subject}\nTo: ${m.to.join(", ")}\n\n${m.text}`,
      forward_of: m.id, mailbox: m.mailbox_id,
    };
  }
  const mine = new Set(myAddresses.map((a) => a.toLowerCase()));
  // Replying to your own sent message goes to its recipients, not to yourself.
  const to = m.direction === "out" ? m.to : [m.reply_to || m.from.address];
  const toBare = to.map(bare);
  const cc = mode === "all" ? [...m.to, ...m.cc].filter((a, i, xs) => !mine.has(bare(a)) && !toBare.includes(bare(a)) && xs.findIndex((x) => bare(x) === bare(a)) === i) : [];
  return { to, cc, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, text: quote(m), in_reply_to: m.id, mailbox: m.mailbox_id };
}
