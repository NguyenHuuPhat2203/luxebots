/**
 * Text with the secrets and personal data taken out of it, for what leaves the machine (an
 * export): `Redactor` finds them, replaces each with a placeholder (`[email-1]`,
 * `[secret:github.token]`) and keeps one numbering, so a value is the same placeholder in
 * every string it is given. Pure: what the machine knows (its secrets, its user) is passed in.
 *
 * ponytail: it lowers the risk and is no guarantee. A name of a person the context does not
 * hold, a postal address and anything said in free words are not found; a secret that is
 * neither known to the store nor shaped like a credential is not found either. A value split
 * over two strings, or written in another encoding than the ones listed, is kept.
 */

/** What kind of thing a placeholder stands for. */
export type Kind =
  | "secret"
  | "credential"
  | "path"
  | "iban"
  | "card"
  | "id"
  | "ip"
  | "mac"
  | "phone"
  | "email"
  | "name"
  | "host";

/** What this machine knows that must not leave it; every field is optional. */
export interface RedactContext {
  /** the store's secrets: name -> value; only a value of 8 characters or more is looked for */
  readonly secrets?: Readonly<Record<string, string>>;
  /** the people and accounts this machine knows: the signed-in account's email and name, a git host's login, the OS user */
  readonly identities?: readonly string[];
  /** the machine's host name */
  readonly host?: string;
}

/** The number of replacements made, by kind (a kind with none is absent). */
export type Counts = Partial<Record<Kind, number>>;

const MIN_SECRET = 8;
const MIN_NAME = 3;

/** A found piece of text: the lower `prio`, the sooner it keeps what it covers when two overlap. */
interface Span {
  start: number;
  end: number;
  prio: number;
  kind: Kind;
  /** what makes two spans the same value (numbering); a secret: its name, a path: unused */
  key: string;
}

const PRIO: Record<Kind, number> = {
  secret: 0,
  credential: 1,
  path: 2,
  iban: 3,
  card: 4,
  id: 5,
  ip: 6,
  mac: 7,
  phone: 8,
  email: 9,
  name: 10,
  host: 10,
};

// ---------------------------------------------------------------------------------------------
// checks that tell a number from a lookalike

/** Luhn's check of a run of digits (a payment card). */
export function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return digits.length > 0 && sum % 10 === 0;
}

/** The mod-97 check of an IBAN written without spaces. */
// ponytail: the check is mod 97 and a length of 15 to 34, not the length of each country's IBAN; a wrong
// string that passes mod 97 (1 in 97) is taken for one, so add the country table if that is ever seen.
export function ibanValid(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  let rest = 0;
  for (const c of iban.slice(4) + iban.slice(0, 4)) {
    const v = /\d/.test(c) ? c : String(c.charCodeAt(0) - 55);
    for (const d of v) rest = (rest * 10 + (d.charCodeAt(0) - 48)) % 97;
  }
  return rest === 1;
}

/** Whether an IPv4 address (no leading zeros) is one that can be anybody's: not loopback, private, link-local or reserved. */
function publicV4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  return !(a === 169 && b === 254);
}

/** An IPv6 address of the global unicast range (`2000::/3`), the only one that is somebody's own: loopback, link-local and unique-local ones stay. */
function globalV6(s: string): boolean {
  const groups = (part: string): string[] | null => {
    if (part === "") return [];
    const g = part.split(":");
    return g.every((x) => /^[0-9a-f]{1,4}$/i.test(x)) ? g : null;
  };
  const halves = s.split("::");
  if (halves.length > 2) return false;
  const left = groups(halves[0]);
  const right = halves.length === 2 ? groups(halves[1]) : [];
  if (left === null || right === null) return false;
  const count = left.length + right.length;
  if (halves.length === 2 ? count > 7 || count < 2 : count !== 8) return false;
  return /^[23][0-9a-f]{3}$/i.test(left[0] ?? "");
}

/** The longest start of `s` (an IBAN as written, with its groups) that is an IBAN, or null. */
function ibanPrefix(s: string): string | null {
  for (let end = s.length; end >= 15; end--) {
    const candidate = s.slice(0, end);
    if (candidate.endsWith(" ") || /[A-Z0-9]/.test(s[end] ?? " ")) continue;
    if (ibanValid(candidate.replaceAll(" ", ""))) return candidate;
  }
  return null;
}

const CARD_START = /^(?:4|5[1-5]|222[1-9]|22[3-9]|2[3-6]|27[01]|2720|3\d|6)/;

/** A run of digits with spaces or dashes: a card when it has a card's length and Luhn's check, and its grouping or its first digits are a card's. */
function cardNumber(text: string): boolean {
  const digits = text.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19 || !luhn(digits)) return false;
  const groups = text.split(/[ -]/);
  if (groups.length > 1) return groups.every((g) => g.length >= 4);
  return CARD_START.test(digits);
}

// ---------------------------------------------------------------------------------------------
// credentials

/** One credential pattern: the whole match is the credential. */
const CREDENTIALS: readonly RegExp[] = [
  /(?<![\w-])sk-ant-[A-Za-z0-9_-]{8,}/g,
  /(?<![\w-])sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g,
  /(?<![\w-])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
  /(?<![\w-])gl(?:pat|dt|rt|oas)-[A-Za-z0-9_-]{16,}/g,
  /(?<![\w-])xox[abposr]-[A-Za-z0-9-]{10,}/g,
  /(?<![\w-])xapp-\d-[A-Za-z0-9-]{10,}/g,
  /(?:https:\/\/)?hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g,
  /(?<![\w.-])[MNO][A-Za-z0-9_-]{23,25}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,38}(?![\w-])/g,
  /(?<![\w:])\d{8,10}:[A-Za-z0-9_-]{35}(?![\w-])/g,
  /(?<![\w-])AIza[0-9A-Za-z_-]{35}/g,
  /(?<![\w-])ya29\.[0-9A-Za-z_-]{20,}/g,
  /(?<![\w-])GOCSPX-[0-9A-Za-z_-]{16,}/g,
  /(?<![A-Z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Z0-9])/g,
  /(?<![\w-])(?:sk|rk)_live_[A-Za-z0-9]{16,}/g,
  /(?<![\w-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
  // a key that was cut short (a clipped output) has no end: it runs to the end of the text
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /(?<![\w-])hc_[A-Za-z0-9_-]{40,}/g,
];

/** `Authorization: Bearer <value>`: the value is the credential. */
const AUTHORIZATION =
  /(?<=authorization\\?["']?[ \t]*[:=][ \t]*\\?["']?(?:bearer|basic|token)[ \t]+)[A-Za-z0-9._~+/=-]{8,}/gi;

/** `scheme://user:password@`: the userinfo is the credential. */
const USERINFO = /(?<=\b[a-z][a-z0-9+.-]*:\/\/)([^\s/@:'"<>]+)(:[^\s/@'"<>]*)?(?=@)/gi;

/** A word of a key's name that makes the key name a secret; `strong`: whatever its value, a short number too. */
const SECRET_WORDS = new Map<string, boolean>([
  ["password", true],
  ["passwd", true],
  ["pwd", true],
  ["passphrase", true],
  ["secret", true],
  ["credential", true],
  ["credentials", true],
  ["apikey", false],
  ["token", false],
  ["auth", false],
  ["authorization", false],
]);

/** Two words in a row that make a key's name a secret's. */
const SECRET_PAIRS = ["api key", "access key", "private key", "client secret"];

/** Whether `key` names a secret: `strong`, `weak` (its value must not be a short number: a count) or null. */
function secretKey(key: string): "strong" | "weak" | null {
  const words = key
    .replace(/^-+/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[_.-]+/)
    .filter(Boolean);
  let found: "strong" | "weak" | null = null;
  const note = (strong: boolean) => {
    found = strong || found === "strong" ? "strong" : "weak";
  };
  for (let i = 0; i < words.length; i++) {
    const w = SECRET_WORDS.get(words[i]);
    if (w !== undefined) note(w);
    if (i > 0 && SECRET_PAIRS.includes(`${words[i - 1]} ${words[i]}`)) note(false);
  }
  return found;
}

/** `key = `, `"key": `, `KEY=`, `?key=`, `--key=`: the key, and what sits between it and its value. */
const KEY = /(?<![\w.-])(-{0,2}[A-Za-z_][\w.-]{0,63})(\\?["']?[ \t]*[:=][ \t]*)/g;

/** A value, at the place it starts: quoted (a quoted one of at most 400 characters), or up to a space, a quote or a stop. */
// ponytail: a quoted value is looked for up to 400 characters, so that one pass over a text stays linear;
// a longer one goes only when its own pattern (JWT, PEM, vendor key) or the store finds it.
const VALUE = /\\"[^"\n]{0,400}?\\"|"[^"\n]{0,400}"|'[^'\n]{0,400}'|[^\s"',;&(){}[\]\\]+/y;

const NOT_SECRETS = new Set([
  "",
  "null",
  "none",
  "nil",
  "undefined",
  "true",
  "false",
  "yes",
  "no",
  "string",
  "number",
  "boolean",
  "required",
  "optional",
  "enabled",
  "disabled",
  "empty",
  "bearer", // `Authorization: Bearer <value>`: the value is what the key names, and its own pattern finds it
  "basic",
  "token",
]);

/** The pairs `PAIR` finds whose key names a secret and whose value is one: the value's place in `text`. */
function pairs(text: string, found: (start: number, end: number) => void): void {
  KEY.lastIndex = 0;
  for (let m = KEY.exec(text); m !== null; m = KEY.exec(text)) {
    const strength = secretKey(m[1]);
    if (strength === null) continue;
    VALUE.lastIndex = KEY.lastIndex;
    const v = VALUE.exec(text);
    if (v === null) continue;
    // what the value holds is not looked at again for keys: one scan of the text stays linear
    KEY.lastIndex += v[0].length;
    let value = v[0];
    let start = v.index;
    if (/^\\?["']/.test(value)) {
      const open = value.startsWith('\\"') ? 2 : 1;
      value = value.slice(open, -open);
      start += open;
    } else if (
      text[start + value.length] === "(" ||
      /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(value)
    ) {
      continue; // a call or a reference in code (`opts.password`), not a value
    }
    if (NOT_SECRETS.has(value.toLowerCase()) || /^[[{<$%*(…]/.test(value)) continue;
    // a count (`token_count: 55`) and a port (`auth-service:8080`) are not what the key names
    if (/^\d{1,6}$/.test(value) && (strength === "weak" || m[2].endsWith(":"))) continue;
    found(start, start + value.length);
  }
}

// ---------------------------------------------------------------------------------------------
// personal data

const EMAIL =
  /(?<![A-Za-z0-9_.+%-])([A-Za-z0-9._%+-]+)@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![A-Za-z0-9_-])/g;

/** Where an `@` is no mail address: a file's name (`logo@2x.png`), an address that only exists as an example. */
const NOT_MAIL_TLD = new Set(
  "png jpg jpeg gif svg webp ico css js mjs ts tsx jsx json html htm txt woff woff2 map lock yml yaml toml xml pdf".split(
    " ",
  ),
);

/** Whether `local@domain` is somebody's address. `git@github.com` is the user of a git remote (ssh), not a mail. */
function mail(local: string, domain: string): boolean {
  const d = domain.toLowerCase();
  if (/(?:^|\.)example\.(?:com|org|net)$/.test(d) || d === "localhost") return false;
  if (NOT_MAIL_TLD.has(d.slice(d.lastIndexOf(".") + 1))) return false;
  return local !== "git";
}

/** `+<country code> …`: 8 to 15 digits with spaces, dots or dashes between. */
const E164 = /(?<![\w+])\+[1-9](?:[ .-]?\d){7,14}(?!\d)/g;
/** A Vietnamese mobile number: `0` then 3, 5, 7, 8 or 9, then 8 digits. */
const VN_PHONE = /(?<![\w.+-])0[35789]\d(?:[ .-]?\d){7}(?![\d]|[.-]\d)/g;
/** A US number: `(415) 555-2671`, `415-555-2671`, `415.555.2671`. */
const US_PHONE = /(?<![\w.+-])(?:\(\d{3}\)[ .-]?|[2-9]\d{2}[.-])\d{3}[ .-]\d{4}(?![\d]|[.-]\d)/g;

const CARD = /(?<!\w|\d[.,-])\d(?:[ -]?\d){12,18}(?!\w|[.,-]\d)/g;
const IBAN = /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?/g;
const IPV4 =
  /(?<![\w.-])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?!\d|\.\d)/g;
const IPV6 = /(?<![\w:.])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}(?![\w:])/gi;
const MAC = /(?<![\w:-])[0-9a-f]{2}([:-])(?:[0-9a-f]{2}\1){4}[0-9a-f]{2}(?![\w:-])/gi;

/**
 * A national id or a social security number, which is only one next to the word for it (a bare
 * 9 or 12 digits is as likely a hash or an id): the context word, a few words, the number.
 */
const NATIONAL_ID =
  /(?<![\p{L}\p{N}])(?:CCCD|CMND|căn cước(?: công dân)?|chứng minh(?: nhân dân| thư)?|SSN|social security(?: number)?)([^\d\n]{0,25}?)(\d{12}|\d{3}[ -]\d{2}[ -]\d{4}|\d{9})(?!\d)/giu;

/** A person's home folder in a path: only its first part is the user's name. */
const HOME_PATH =
  /(?<![\w.~-])(?:[A-Za-z]:(?:\\\\?|\/)Users(?:\\\\?|\/)|(?:\/mnt\/[a-z])?\/(?:home|Users)\/)(?!(?:Public|Default|Shared)(?![\w~-]))[^\\/\s"'<>|:*?]+/g;

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every form `value` takes in a text: as is, in JSON, in a URL, in base64 (padded or not, URL-safe or not). */
// ponytail: base64 is matched where the whole value starts on a 3-byte boundary of what is encoded (the value alone
// or after a prefix of 3n bytes); at another offset the credential patterns are the only net.
function forms(value: string): string[] {
  const b64 = Buffer.from(value, "utf-8").toString("base64");
  const all = new Set([
    value,
    JSON.stringify(value).slice(1, -1),
    encodeURIComponent(value),
    b64,
    b64.replace(/=+$/, ""),
    b64.replace(/=+$/, "").replaceAll("+", "-").replaceAll("/", "_"),
    encodeURIComponent(b64),
  ]);
  return [...all].filter((f) => f.length >= MIN_SECRET);
}

/** One alternation of `words`, longest first so that a longer one is not cut by a shorter; null for none. */
function alternation(words: Iterable<string>, flags: string, bound: boolean): RegExp | null {
  const list = [...new Set(words)].sort((a, b) => b.length - a.length).map(escapeRegex);
  if (list.length === 0) return null;
  const body = list.join("|");
  return new RegExp(
    bound ? `(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])` : body,
    `${flags}u`,
  );
}

/**
 * Takes the secrets and personal data out of every text it is given, one numbering for all
 * of them: the same value is the same placeholder wherever it comes (`[email-1]`), two
 * values are two (`[email-1]`, `[email-2]`). A secret of the store is `[secret:<its name>]`.
 */
export class Redactor {
  private readonly known: RegExp | null;
  private readonly named = new Map<string, string>();
  private readonly people: RegExp | null;
  private readonly machine: RegExp | null;
  private readonly numbers = new Map<string, number>();
  private readonly seen = new Map<string, number>();
  private readonly made: Counts = {};

  constructor(ctx: RedactContext = {}) {
    for (const [name, value] of Object.entries(ctx.secrets ?? {})) {
      if (value.length < MIN_SECRET) continue;
      for (const f of forms(value)) if (!this.named.has(f)) this.named.set(f, name);
    }
    this.known = alternation(this.named.keys(), "g", false);
    const names = (ctx.identities ?? []).map((s) => s.trim()).filter((s) => s.length >= MIN_NAME);
    this.people = alternation(names, "gi", true);
    const host = ctx.host?.trim() ?? "";
    this.machine =
      host.length >= MIN_NAME && host.toLowerCase() !== "localhost"
        ? alternation([host], "gi", true)
        : null;
  }

  /** How many replacements were made so far, by kind. */
  get counts(): Counts {
    return { ...this.made };
  }

  /** `text` with what is secret or personal in it replaced by placeholders. */
  redact(text: string): string {
    if (text === "") return text;
    const spans = this.find(text);
    if (spans.length === 0) return text;
    let out = "";
    let at = 0;
    for (const s of spans) {
      out += text.slice(at, s.start) + this.placeholder(s);
      at = s.end;
    }
    return out + text.slice(at);
  }

  private placeholder(s: Span): string {
    this.made[s.kind] = (this.made[s.kind] ?? 0) + 1;
    if (s.kind === "secret") return `[secret:${s.key}]`;
    if (s.kind === "path") return "~";
    const id = `${s.kind}:${s.key}`;
    let n = this.numbers.get(id);
    if (n === undefined) {
      n = (this.seen.get(s.kind) ?? 0) + 1;
      this.seen.set(s.kind, n);
      this.numbers.set(id, n);
    }
    return `[${s.kind}-${n}]`;
  }

  /** The spans to replace, in the order of the text: where two overlap the one of the lower `prio` stays, then the first, then the longer. */
  private find(text: string): Span[] {
    const all: Span[] = [];
    const add = (kind: Kind, start: number, end: number, key = text.slice(start, end)): void => {
      all.push({ start, end, prio: PRIO[kind], kind, key });
    };
    if (this.known) {
      for (const m of text.matchAll(this.known)) {
        add("secret", m.index, m.index + m[0].length, this.named.get(m[0]));
      }
    }
    for (const re of CREDENTIALS) {
      for (const m of text.matchAll(re)) add("credential", m.index, m.index + m[0].length);
    }
    for (const m of text.matchAll(AUTHORIZATION)) {
      add("credential", m.index, m.index + m[0].length);
    }
    for (const m of text.matchAll(USERINFO)) {
      // `ssh://git@host` names no one's secret: a name alone is one only when it is long like a token
      if (m[2] !== undefined || m[1].length >= 20)
        add("credential", m.index, m.index + m[0].length);
    }
    pairs(text, (start, end) => add("credential", start, end));
    for (const m of text.matchAll(HOME_PATH)) add("path", m.index, m.index + m[0].length);
    each(IBAN, text, (m) => {
      const iban = ibanPrefix(m[0]);
      if (iban === null) return false;
      add("iban", m.index, m.index + iban.length, iban.replaceAll(" ", ""));
      return true;
    });
    each(CARD, text, (m) => {
      if (!cardNumber(m[0])) return false;
      add("card", m.index, m.index + m[0].length, m[0].replace(/\D/g, ""));
      return true;
    });
    for (const m of text.matchAll(NATIONAL_ID)) {
      const end = m.index + m[0].length;
      add("id", end - m[2].length, end, m[2].replace(/\D/g, ""));
    }
    for (const m of text.matchAll(IPV4)) {
      if (publicV4(m[0])) add("ip", m.index, m.index + m[0].length);
    }
    for (const m of text.matchAll(IPV6)) {
      if (globalV6(m[0])) add("ip", m.index, m.index + m[0].length, m[0].toLowerCase());
    }
    for (const m of text.matchAll(MAC)) {
      add("mac", m.index, m.index + m[0].length, m[0].toLowerCase().replaceAll("-", ":"));
    }
    for (const re of [E164, VN_PHONE, US_PHONE]) {
      for (const m of text.matchAll(re)) {
        add("phone", m.index, m.index + m[0].length, m[0].replace(/\D/g, ""));
      }
    }
    for (const m of text.matchAll(EMAIL)) {
      if (mail(m[1], m[2])) {
        add("email", m.index, m.index + m[0].length, m[0].toLowerCase());
      }
    }
    if (this.people) {
      for (const m of text.matchAll(this.people)) {
        add("name", m.index, m.index + m[0].length, m[0].toLowerCase());
      }
    }
    if (this.machine) {
      for (const m of text.matchAll(this.machine)) {
        add("host", m.index, m.index + m[0].length, m[0].toLowerCase());
      }
    }
    return keep(all, text.length);
  }
}

/**
 * Every match of `re` in `text` that `take` accepts. One it refuses may hide the real one
 * (`12 4111 1111 1111 1111`), so the search goes on from the next character.
 */
function each(re: RegExp, text: string, take: (m: RegExpExecArray) => boolean): void {
  re.lastIndex = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (!take(m)) re.lastIndex = m.index + 1;
  }
}

/** The spans of `all` that stay, in the order of the text. */
function keep(all: Span[], length: number): Span[] {
  all.sort((a, b) => a.prio - b.prio || a.start - b.start || b.end - b.start - (a.end - a.start));
  const taken = new Uint8Array(length);
  const kept: Span[] = [];
  for (const s of all) {
    let free = true;
    for (let i = s.start; i < s.end && free; i++) free = taken[i] === 0;
    if (!free) continue;
    taken.fill(1, s.start, s.end);
    kept.push(s);
  }
  return kept.sort((a, b) => a.start - b.start);
}

/** One text redacted on its own: the text and what was replaced. */
export function redact(text: string, ctx: RedactContext = {}): { text: string; counts: Counts } {
  const r = new Redactor(ctx);
  const out = r.redact(text);
  return { text: out, counts: r.counts };
}
