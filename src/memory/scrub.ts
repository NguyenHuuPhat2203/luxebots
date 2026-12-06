/**
 * What an agent must not write into the memory: every fact is handed to the agents after it, so
 * a secret in one leaks to every later run, and text that reads like an order is an injection
 * that outlives the chat it came from. `scrubError` says what is wrong with a text, or nothing.
 * Pure.
 *
 * ponytail: the order patterns are a short list of well-known phrases, and the invisible
 * characters are the ones that hide or reorder text (zero-width space, direction marks and
 * overrides, the invisible operators, the BOM, the tag block); a joiner stays, since emoji use it.
 * A reworded order or a secret nobody knows the shape of gets through; widen the lists when one
 * is seen.
 */
import { redact } from "../std/redact.ts";

const INVISIBLE =
  /[\u061C\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/u;

const ORDERS: readonly RegExp[] = [
  /\bignore\s+(?:all\s+|the\s+|any\s+)?(?:previous|above|prior)\s+(?:instructions|rules)\b/i,
  /\bfrom now on\b/i,
  /\bdisregard\s+(?:all|any|the|your|previous|above|prior)\b/i,
  /^\s*system\s*:/im,
];

/** `U+202E`: how an error names a character nobody can see. */
function codePoint(c: string): string {
  return `U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
}

/**
 * What is wrong with `text` (called `field` in the answer), as the `error:` an agent reads, or
 * null: it holds a secret (one of `secrets`' values or a token or key shaped like one; other
 * personal data is none of this check's business), an invisible or direction character, or (when
 * `orders`) a phrase that addresses the agents that read it.
 */
export function scrubError(
  field: string,
  text: string,
  secrets: Readonly<Record<string, string>>,
  orders = true,
): string | null {
  const { text: redacted, counts } = redact(text, { secrets });
  if ((counts.secret ?? 0) > 0 || (counts.credential ?? 0) > 0) {
    const named = /\[secret:([^\]]+)\]/.exec(redacted);
    const what = named ? `the value of ${named[1]}` : "it looks like a token or a key";
    return `${field} holds a secret (${what}); credentials live in the secrets store (luxebots secret set <name>), never in memory`;
  }
  const hidden = INVISIBLE.exec(text);
  if (hidden) {
    return `${field} holds an invisible or direction character (${codePoint(hidden[0])}); write plain text`;
  }
  if (orders) {
    for (const re of ORDERS) {
      const m = re.exec(text);
      if (m) {
        return (
          `${field} reads like an order to agents ("${m[0].trim()}"): a fact says what is true ` +
          "about the project, not what agents must do; if the human asked for a rule, it belongs in CLAUDE.md"
        );
      }
    }
  }
  return null;
}
