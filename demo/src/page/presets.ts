import type { OutsideMail } from "../contract.ts";
import { pdf } from "../pdf.ts";

interface Preset { name: string; about: string; mail: OutsideMail }

const picture = (host: string) => `<html><body style="font-family:Georgia,serif;color:#222222"><img src="https://${host}/spring.png" width="480" alt="Spring range">
<h1 style="color:#2f6b3a">New this spring</h1><p>Forty new colors of bar tape, and one very good bell.</p>
<p><a href="https://${host}/spring">See the range</a></p><p style="font-size:12px;color:#777777"><a href="https://${host}/unsubscribe">Unsubscribe</a></p></body></html>`;

export const PRESETS: Preset[] = [
  { name: "Customer question", about: "An ordinary message. The Order lookup function labels it.",
    mail: { from: "Mina Park <mina@parkfamily.test>", to: "support@example.com", subject: "Question about order HL-2104", text: "Hi,\n\nCan I still change the color of the bike in order HL-2104 to green?\n\nThanks,\nMina" } },
  { name: "Invoice with a PDF", about: "The Invoices rule labels it.",
    mail: { from: "Northgate Components <accounts@northgate.test>", to: "billing@example.com", subject: "Invoice NG-7850", text: "Please find attached invoice NG-7850 for 212.00.\n\nNorthgate Components", attachment: { filename: "NG-7850.pdf", contentType: "application/pdf", content: pdf(["Northgate Components", "Invoice NG-7850", "8 saddles          212.00", "Total due          212.00"]) } } },
  { name: "Newsletter with tracking images", about: "Filed without reaching the inbox. Its images stay hidden until you ask for them.",
    mail: { from: "Bar Tape Monthly <news@bartape.test>", to: "avery@example.com", subject: "New this spring", text: "Forty new colors of bar tape.", html: picture("bartape.test"), headers: { "List-Unsubscribe": "<https://bartape.test/unsubscribe>" } } },
  { name: "Spoofed sender", about: "Claims to be from your own domain and fails DMARC, so it's marked Suspicious.",
    mail: { from: "Avery Quinn <avery@example.com>", to: "support@example.com", subject: "Urgent: pay this today", text: "Please pay the attached invoice today and don't tell anyone.\n\nAvery", auth: "fail" } },
  { name: "Program attached", about: "Goes to Spam, labelled Quarantine.",
    mail: { from: "Parcel Desk <delivery@parceldesk.test>", to: "support@example.com", subject: "Your parcel label", text: "Run the attached file to print your label.", attachment: { filename: "label.exe", contentType: "application/octet-stream", content: new TextEncoder().encode("Only text, named like a program.") } } },
  { name: "Card number", about: "The number is removed before the message is stored.",
    mail: { from: "Theo Blanc <theo@blanc.test>", to: "billing@example.com", subject: "My card for the repair", text: "Hello,\n\nPlease charge my card: 4242 4242 4242 4242.\n\nTheo" } },
  { name: "Blocked sender", about: "Refused before it gets in, because its domain is on the block list.",
    mail: { from: "Prizes <win@mega-prizes.test>", to: "avery@example.com", subject: "You won again", text: "Claim your prize now." } },
  { name: "Unknown address", about: "Refused: example.com has no such address and no catch-all.",
    mail: { from: "Old Friend <friend@faraway.test>", to: "old-employee@example.com", subject: "Are you still there?", text: "Hello?" } },
];
