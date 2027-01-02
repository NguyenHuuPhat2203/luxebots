const HEX: number = 16;
const MAX_CODE_POINT: number = 0x10ffff;
const MAX_HTML_CHARS: number = 200_000;
const MAX_HEADER_CHARS: number = 100_000;

export function bytesText(bytes: Uint8Array, charset: string = "utf-8"): string {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return new TextDecoder().decode(bytes);
  }
}

function quotedPrintableBytes(text: string): Uint8Array {
  const bytes: number[] = [];
  for (const [piece, hex] of text.replaceAll("_", " ").matchAll(/=([0-9A-Fa-f]{2})|[^=]|=/g)) {
    if (hex) bytes.push(Number.parseInt(hex, HEX));
    else bytes.push(...Buffer.from(piece));
  }
  return Uint8Array.from(bytes);
}

export function decodeWords(header: string): string {
  return header
    .replace(/(\?=)\s+(?==\?)/g, "$1")
    .replace(
      /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g,
      (_, charset: string, kind: string, text: string): string =>
        bytesText(
          kind.toLowerCase() === "b" ? Buffer.from(text, "base64") : quotedPrintableBytes(text),
          charset.split("*")[0],
        ),
    );
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function entityText(whole: string, name: string): string {
  if (name.startsWith("#")) {
    const code: number =
      name[1] === "x" || name[1] === "X"
        ? Number.parseInt(name.slice(2), HEX)
        : Number(name.slice(1));
    return Number.isInteger(code) && code > 0 && code <= MAX_CODE_POINT
      ? String.fromCodePoint(code)
      : whole;
  }
  return ENTITIES[name] ?? whole;
}

function withoutClosedTags(text: string): string {
  return text.replace(/<[^>]*(>|$)/g, (whole: string, close: string): string =>
    close === "" ? whole : "",
  );
}

export function htmlText(html: string): string {
  const unmarked: string = html
    .slice(0, MAX_HTML_CHARS)
    .replace(/<(head|style|script)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<br\b[^<>]*>|<\/(p|div|tr|li|h[1-6])\s*>/gi, "\n");
  return withoutClosedTags(unmarked)
    .replace(/&(#[0-9]+|#[xX][0-9A-Fa-f]+|[a-z]+);/g, entityText)
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function addresses(header: string): string[] {
  return header
    .slice(0, MAX_HEADER_CHARS)
    .split(/[\s<>,;"()]+/)
    .filter((word) => /.@./.test(word));
}
