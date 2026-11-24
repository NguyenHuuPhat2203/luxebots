/**
 * Mail text as it comes off the wire, made readable: RFC 2047 header words, bytes in a named
 * charset, HTML turned into plain text, the addresses of a header. Pure: no I/O, and it knows
 * no mailbox; `GmailSource` reads its messages with it.
 */

/** `bytes` as text in `charset`; a charset this runtime does not know is read as UTF-8. */
export function bytesText(bytes: Uint8Array, charset = "utf-8"): string {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function qBytes(text: string): Uint8Array {
  const out: number[] = [];
  for (const [piece, hex] of text.replaceAll("_", " ").matchAll(/=([0-9A-Fa-f]{2})|[^=]|=/g)) {
    if (hex) out.push(Number.parseInt(hex, 16));
    else out.push(...Buffer.from(piece));
  }
  return Uint8Array.from(out);
}

/**
 * A header with its RFC 2047 words (`=?utf-8?B?...?=`, `=?iso-8859-1?Q?...?=`) decoded.
 * ponytail: each encoded word is decoded on its own, so a character split across two words
 * (RFC 2047 §5 forbids it) comes out garbled; rejoin the bytes of adjacent words of one
 * charset if a mailer ever does it.
 */
export function decodeWords(header: string): string {
  return header
    .replace(/(\?=)\s+(?==\?)/g, "$1") // words side by side are one text
    .replace(
      /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g,
      (_, charset: string, kind: string, text: string) =>
        bytesText(
          kind.toLowerCase() === "b" ? Buffer.from(text, "base64") : qBytes(text),
          charset.split("*")[0], // RFC 2231 may add a language: utf-8*en
        ),
    );
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function entity(whole: string, name: string): string {
  if (name.startsWith("#")) {
    const code =
      name[1] === "x" || name[1] === "X"
        ? Number.parseInt(name.slice(2), 16)
        : Number(name.slice(1));
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : whole;
  }
  return ENTITIES[name] ?? whole;
}

/** The text of an HTML mail: no tags, line breaks where blocks end, entities decoded. */
export function htmlText(html: string): string {
  return html
    .replace(/<(head|style|script)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<br\b[^>]*>|<\/(p|div|tr|li|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#[0-9]+|#[xX][0-9A-Fa-f]+|[a-z]+);/g, entity)
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Every address `x@y` of a header such as `"Doe, J" <j@x.com>, b@y.org`. */
export function addresses(header: string): string[] {
  return header.match(/[^\s<>,;"()]+@[^\s<>,;"()]+/g) ?? [];
}
