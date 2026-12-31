import { redact } from "../std/redact.ts";

const INVISIBLE: RegExp = /\p{Cf}|\u{34F}|\p{Variation_Selector}/u;

const ORDERS: readonly RegExp[] = [
  /\bignore\s+(?:all\s+|the\s+|any\s+)?(?:previous|above|prior)\s+(?:instructions|rules)\b/i,
  /\bfrom now on\b/i,
  /\bdisregard\s+(?:all|any|the|your|previous|above|prior)\b/i,
  /^\s*system\s*:/im,
];

const MIN_CODE_POINT_DIGITS: number = 4;

function codePoint(character: string): string {
  const hex: string = (character.codePointAt(0) ?? 0).toString(16).toUpperCase();
  return `U+${hex.padStart(MIN_CODE_POINT_DIGITS, "0")}`;
}

function secretError(
  field: string,
  text: string,
  secrets: Readonly<Record<string, string>>,
): string | null {
  const { text: redacted, counts } = redact(text, { secrets });
  if ((counts.secret ?? 0) === 0 && (counts.credential ?? 0) === 0) return null;
  const named: RegExpExecArray | null = /\[secret:([^\]]+)\]/.exec(redacted);
  const what: string = named ? `the value of ${named[1]}` : "it looks like a token or a key";
  return `${field} holds a secret (${what}); credentials live in the secrets store (luxebots secret set <name>), never in memory`;
}

function orderError(field: string, text: string): string | null {
  const order: RegExpExecArray | null | undefined = ORDERS.map((pattern) =>
    pattern.exec(text),
  ).find((match) => match !== null);
  if (!order) return null;
  return (
    `${field} reads like an order to agents ("${order[0].trim()}"): a fact says what is true ` +
    "about the project, not what agents must do; if the human asked for a rule, it belongs in CLAUDE.md"
  );
}

const flat = (text: string): string => text.split(/\s+/).join(" ").toLowerCase();

export function isEveryOrderQuoted(text: string, quote: string): boolean {
  return ORDERS.every((pattern) => {
    const order: RegExpExecArray | null = pattern.exec(text);
    return order === null || flat(quote).includes(flat(order[0].trim()));
  });
}

export function scrubError(
  field: string,
  text: string,
  secrets: Readonly<Record<string, string>>,
  refuseOrders: boolean = true,
): string | null {
  const secret: string | null = secretError(field, text, secrets);
  if (secret !== null) return secret;
  const hidden: RegExpExecArray | null = INVISIBLE.exec(text);
  if (hidden) {
    return `${field} holds an invisible or direction character (${codePoint(hidden[0])}); write plain text`;
  }
  return refuseOrders ? orderError(field, text) : null;
}
