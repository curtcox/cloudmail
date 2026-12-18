// Card-number redaction (PLAN §8). A card number is a run of 13 to 19 digits, optionally grouped
// by single spaces or dashes, that passes the Luhn check and is not part of a longer number. It is
// replaced by a marker that keeps the last four digits, so people can still tell cards apart.

const CANDIDATE = /(?<![\d-])\d(?:[ -]?\d){12,18}(?![ -]?\d)/g;

/** The Luhn checksum over a string of digits. */
export function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

export const redactionMarker = (last4: string) => `[card ••••${last4}]`;

/** Replace card numbers in text; returns the new text and how many were replaced. */
export function redactCardNumbers(text: string): { text: string; count: number } {
  let count = 0;
  const out = text.replace(CANDIDATE, (run) => {
    const digits = run.replace(/[ -]/g, "");
    // One kind of separator only: "4111 1111-1111 1111" is more likely two numbers than one card.
    if (/ /.test(run) && /-/.test(run)) return run;
    if (digits.length < 13 || digits.length > 19 || /^(\d)\1+$/.test(digits) || !luhn(digits)) return run;
    count++;
    return redactionMarker(digits.slice(-4));
  });
  return { text: out, count };
}
