type RedactionKind =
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

export const TOKEN_PREFIXES = {
  anthropic: ["sk-ant-"],
  slack: ["xoxb-", "xoxp-", "xapp-"],
  googleSecret: ["GOCSPX-"],
  googleKey: ["AIza"],
  git: [
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "ghr_",
    "github_pat_",
    "glpat-",
    "gldt-",
    "glrt-",
    "gloas-",
  ],
  aws: ["AKIA"],
} as const;

const TOKEN_PATTERN = new RegExp(
  `(?:${Object.values(TOKEN_PREFIXES).flat().join("|")})[A-Za-z0-9_-]*`,
  "g",
);

export interface RedactContext {
  readonly secrets?: Readonly<Record<string, string>>;
  readonly identities?: readonly string[];
  readonly host?: string;
}

export type RedactionCounts = Partial<Record<RedactionKind, number>>;

const MIN_SECRET_CHARS: number = 8;
const MIN_NAME_CHARS: number = 3;
const TOKEN_LIKE_USER_CHARS: number = 20;

interface Span {
  start: number;
  end: number;
  priority: number;
  kind: RedactionKind;
  key: string;
}

interface Found {
  readonly start: number;
  readonly end: number;
  readonly key: string;
}

interface Rule {
  readonly kind: RedactionKind;
  readonly pattern: RegExp;
  readonly spanOf: (match: RegExpExecArray) => Found | null;
  readonly retriesRefused?: boolean;
}

const OVERLAP_PRIORITY: Record<RedactionKind, number> = {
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

export function passesLuhn(digits: string): boolean {
  let sum = 0;
  let isDoubled = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (isDoubled) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    isDoubled = !isDoubled;
  }
  return digits.length > 0 && sum % 10 === 0;
}

export function isValidIban(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  let remainder = 0;
  for (const character of iban.slice(4) + iban.slice(0, 4)) {
    const value = /\d/.test(character) ? character : String(character.charCodeAt(0) - 55);
    for (const digit of value) remainder = (remainder * 10 + (digit.charCodeAt(0) - 48)) % 97;
  }
  return remainder === 1;
}

function isPublicV4(address: string): boolean {
  const [first, second] = address.split(".").map(Number);
  if (first === 0 || first === 10 || first === 127 || first >= 224) return false;
  if (first === 172 && second >= 16 && second <= 31) return false;
  if (first === 192 && second === 168) return false;
  return !(first === 169 && second === 254);
}

function groupsOf(part: string): string[] | null {
  if (part === "") return [];
  const groups = part.split(":");
  return groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group)) ? groups : null;
}

function isGlobalV6(address: string): boolean {
  const halves = address.split("::");
  if (halves.length > 2) return false;
  const isShortened = halves.length === 2;
  const left = groupsOf(halves[0]);
  const right = isShortened ? groupsOf(halves[1]) : [];
  if (left === null || right === null) return false;
  const count = left.length + right.length;
  const hasValidCount = isShortened ? count >= 2 && count <= 7 : count === 8;
  return hasValidCount && /^[23][0-9a-f]{3}$/i.test(left[0] ?? "");
}

const SHORTEST_IBAN_CHARS: number = 15;

function ibanPrefix(written: string): string | null {
  for (let end = written.length; end >= SHORTEST_IBAN_CHARS; end--) {
    const candidate = written.slice(0, end);
    if (candidate.endsWith(" ") || /[A-Z0-9]/.test(written[end] ?? " ")) continue;
    if (isValidIban(candidate.replaceAll(" ", ""))) return candidate;
  }
  return null;
}

const CARD_START: RegExp = /^(?:4|5[1-5]|222[1-9]|22[3-9]|2[3-6]|27[01]|2720|3\d|6)/;

function isCardNumber(text: string): boolean {
  const digits = text.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19 || !passesLuhn(digits)) return false;
  const groups = text.split(/[ -]/);
  if (groups.length > 1) return groups.every((group) => group.length >= 4);
  return CARD_START.test(digits);
}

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
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /(?<![\w-])hc_[A-Za-z0-9_-]{40,}/g,
];

const AUTHORIZATION: RegExp =
  /(authorization\\?["']?[ \t]*[:=][ \t]*\\?["']?(?:bearer|basic|token)[ \t]+)([A-Za-z0-9._~+/=-]{8,})/gi;

const USERINFO: RegExp = /(?<=\b[a-z][a-z0-9+.-]*:\/\/)([^\s/@:'"<>]+)(:[^\s/@'"<>]*)?(?=@)/gi;

const HOLDS_SECRET_WHATEVER_ITS_VALUE: ReadonlyMap<string, boolean> = new Map([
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

const SECRET_WORD_PAIRS: readonly string[] = [
  "api key",
  "access key",
  "private key",
  "client secret",
];

type SecretKeyStrength = "strong" | "weak";

function wordsOfKey(key: string): string[] {
  return key
    .replace(/^-+/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[_.-]+/)
    .filter(Boolean);
}

function secretKeyStrength(key: string): SecretKeyStrength | null {
  const words = wordsOfKey(key);
  if (words.some((word) => HOLDS_SECRET_WHATEVER_ITS_VALUE.get(word) === true)) return "strong";
  const isNamed = words.some(
    (word, index) =>
      HOLDS_SECRET_WHATEVER_ITS_VALUE.has(word) ||
      (index > 0 && SECRET_WORD_PAIRS.includes(`${words[index - 1]} ${word}`)),
  );
  return isNamed ? "weak" : null;
}

const KEY: RegExp = /(?<![\w.-])(-{0,2}[A-Za-z_][\w.-]{0,63})(\\?["']?[ \t]*[:=][ \t]*)/g;

const KEY_VALUE: RegExp =
  /\\"[^"\n]{0,400}?\\"|"[^"\n]{0,400}"|'[^'\n]{0,400}'|[^\s"',;&(){}[\]\\]+/y;

const NOT_SECRETS: ReadonlySet<string> = new Set([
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
  "bearer",
  "basic",
  "token",
]);

interface KeyValue {
  readonly value: string;
  readonly start: number;
}

function isCodeExpression(text: string, value: string, start: number): boolean {
  return (
    text[start + value.length] === "(" || /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(value)
  );
}

function literalValue(text: string, match: RegExpExecArray): KeyValue | null {
  const [value] = match;
  if (!/^\\?["']/.test(value)) {
    return isCodeExpression(text, value, match.index) ? null : { value, start: match.index };
  }
  const quoteLength = value.startsWith('\\"') ? 2 : 1;
  return { value: value.slice(quoteLength, -quoteLength), start: match.index + quoteLength };
}

function isPlaceholderValue(value: string): boolean {
  return NOT_SECRETS.has(value.toLowerCase()) || /^[[{<$%*(…]/.test(value);
}

function isCountOrPort(value: string, strength: SecretKeyStrength, separator: string): boolean {
  return /^\d{1,6}$/.test(value) && (strength === "weak" || separator.endsWith(":"));
}

function secretValueAt(
  text: string,
  keyMatch: RegExpExecArray,
  match: RegExpExecArray,
): KeyValue | null {
  const [, key, separator] = keyMatch;
  const strength = secretKeyStrength(key);
  const found = literalValue(text, match);
  if (strength === null || found === null) return null;
  if (isPlaceholderValue(found.value) || isCountOrPort(found.value, strength, separator)) {
    return null;
  }
  return found;
}

function findSecretAssignments(text: string, found: (start: number, end: number) => void): void {
  KEY.lastIndex = 0;
  for (let keyMatch = KEY.exec(text); keyMatch !== null; keyMatch = KEY.exec(text)) {
    if (secretKeyStrength(keyMatch[1]) === null) continue;
    KEY_VALUE.lastIndex = KEY.lastIndex;
    const match = KEY_VALUE.exec(text);
    if (match === null) continue;
    KEY.lastIndex += match[0].length;
    const secret = secretValueAt(text, keyMatch, match);
    if (secret) found(secret.start, secret.start + secret.value.length);
  }
}

const EMAIL: RegExp =
  /(?<![A-Za-z0-9_.+%-])([A-Za-z0-9._%+-]+)@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![A-Za-z0-9_-])/g;

const FILE_EXTENSIONS_AFTER_AT: ReadonlySet<string> = new Set(
  "png jpg jpeg gif svg webp ico css js mjs ts tsx jsx json html htm txt woff woff2 map lock yml yaml toml xml pdf".split(
    " ",
  ),
);

function isPersonalEmail(local: string, domain: string): boolean {
  const lowered = domain.toLowerCase();
  if (/(?:^|\.)example\.(?:com|org|net)$/.test(lowered) || lowered === "localhost") return false;
  if (FILE_EXTENSIONS_AFTER_AT.has(lowered.slice(lowered.lastIndexOf(".") + 1))) return false;
  return local !== "git";
}

const E164: RegExp = /(?<![\w+])\+[1-9](?:[ .-]?\d){7,14}(?!\d)/g;
const VN_PHONE: RegExp = /(?<![\w.+-])0[35789]\d(?:[ .-]?\d){7}(?![\d]|[.-]\d)/g;
const US_PHONE: RegExp =
  /(?<![\w.+-])(?:\(\d{3}\)[ .-]?|[2-9]\d{2}[.-])\d{3}[ .-]\d{4}(?![\d]|[.-]\d)/g;

const CARD: RegExp = /(?<!\w|\d[.,-])\d(?:[ -]?\d){12,18}(?!\w|[.,-]\d)/g;
const IBAN: RegExp = /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?/g;
const IPV4: RegExp =
  /(?<![\w.-])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?!\d|\.\d)/g;
const IPV6: RegExp = /(?<![\w:.])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}(?![\w:])/gi;
const MAC: RegExp = /(?<![\w:-])[0-9a-f]{2}([:-])(?:[0-9a-f]{2}\1){4}[0-9a-f]{2}(?![\w:-])/gi;

const NATIONAL_ID: RegExp =
  /(?<![\p{L}\p{N}])(?:CCCD|CMND|căn cước(?: công dân)?|chứng minh(?: nhân dân| thư)?|SSN|social security(?: number)?)([^\d\n]{0,25}?)(\d{12}|\d{3}[ -]\d{2}[ -]\d{4}|\d{9})(?!\d)/giu;

const HOME_PATH: RegExp =
  /(?<![\w.~-])(?:[A-Za-z]:(?:\\\\?|\/)Users(?:\\\\?|\/)|(?:\/mnt\/[a-z])?\/(?:home|Users)\/)(?!(?:Public|Default|Shared)(?![\w~-]))[^\\/\s"'<>|:*?]+/g;

interface MatchChecks {
  readonly accepts?: (match: RegExpExecArray) => boolean;
  readonly keyOf?: (text: string) => string;
}

const asWritten = (text: string): string => text;
const lowered = (text: string): string => text.toLowerCase();
const digitsOf = (text: string): string => text.replace(/\D/g, "");

function wholeMatch(kind: RedactionKind, pattern: RegExp, checks: MatchChecks = {}): Rule {
  const { accepts, keyOf = asWritten } = checks;
  return {
    kind,
    pattern,
    spanOf: (match: RegExpExecArray): Found | null => {
      if (accepts && !accepts(match)) return null;
      return { start: match.index, end: match.index + match[0].length, key: keyOf(match[0]) };
    },
  };
}

const CREDENTIAL_RULES: readonly Rule[] = [
  ...CREDENTIALS.map((pattern) => wholeMatch("credential", pattern)),
  {
    kind: "credential",
    pattern: AUTHORIZATION,
    spanOf: (match: RegExpExecArray): Found => ({
      start: match.index + match[1].length,
      end: match.index + match[0].length,
      key: match[2],
    }),
  },
  wholeMatch("credential", USERINFO, {
    accepts: (match: RegExpExecArray): boolean =>
      match[2] !== undefined || match[1].length >= TOKEN_LIKE_USER_CHARS,
  }),
];

const PERSONAL_RULES: readonly Rule[] = [
  wholeMatch("path", HOME_PATH),
  {
    kind: "iban",
    pattern: IBAN,
    retriesRefused: true,
    spanOf: (match: RegExpExecArray): Found | null => {
      const iban = ibanPrefix(match[0]);
      if (iban === null) return null;
      return { start: match.index, end: match.index + iban.length, key: iban.replaceAll(" ", "") };
    },
  },
  {
    ...wholeMatch("card", CARD, {
      accepts: (match: RegExpExecArray): boolean => isCardNumber(match[0]),
      keyOf: digitsOf,
    }),
    retriesRefused: true,
  },
  {
    kind: "id",
    pattern: NATIONAL_ID,
    spanOf: (match: RegExpExecArray): Found => {
      const end = match.index + match[0].length;
      return { start: end - match[2].length, end, key: digitsOf(match[2]) };
    },
  },
  wholeMatch("ip", IPV4, { accepts: (match: RegExpExecArray): boolean => isPublicV4(match[0]) }),
  wholeMatch("ip", IPV6, {
    accepts: (match: RegExpExecArray): boolean => isGlobalV6(match[0]),
    keyOf: lowered,
  }),
  wholeMatch("mac", MAC, {
    keyOf: (text: string): string => text.toLowerCase().replaceAll("-", ":"),
  }),
  wholeMatch("phone", E164, { keyOf: digitsOf }),
  wholeMatch("phone", VN_PHONE, { keyOf: digitsOf }),
  wholeMatch("phone", US_PHONE, { keyOf: digitsOf }),
  wholeMatch("email", EMAIL, {
    accepts: (match: RegExpExecArray): boolean => isPersonalEmail(match[1], match[2]),
    keyOf: lowered,
  }),
];

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function encodingsOf(value: string): string[] {
  const base64 = Buffer.from(value, "utf-8").toString("base64");
  const unpadded = base64.replace(/=+$/, "");
  const forms = new Set([
    value,
    JSON.stringify(value).slice(1, -1),
    encodeURIComponent(value),
    base64,
    unpadded,
    unpadded.replaceAll("+", "-").replaceAll("/", "_"),
    encodeURIComponent(base64),
  ]);
  return [...forms].filter((form) => form.length >= MIN_SECRET_CHARS);
}

function alternation(
  words: Iterable<string>,
  { flags, isWholeWord }: { flags: string; isWholeWord: boolean },
): RegExp | null {
  const escaped = [...new Set(words)]
    .sort((first, second) => second.length - first.length)
    .map(escapeRegex);
  if (escaped.length === 0) return null;
  const body = escaped.join("|");
  const bounded = `(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])`;
  return new RegExp(isWholeWord ? bounded : body, `${flags}u`);
}

const AUTHORIZATION_SCHEME: RegExp = /^(?:bearer|basic|token)\s+/i;
const KEY_ENDS_IN_SECRET: RegExp = /(?:password|passwd|secret|token|apikey)$/i;
const ADDRESS_OR_PATH: RegExp =
  /^(?:[a-z][a-z0-9+.-]*:\/\/|\.{1,2}[\\/]|~[\\/]|[A-Za-z]:[\\/]|\/[\w.-]+\/)/i;
const MIN_RANDOM_CHARS: number = 12;

function looksRandom(value: string): boolean {
  return (
    value.length >= MIN_RANDOM_CHARS &&
    !/\s/.test(value) &&
    value.split(/[-_.:/]/).some((part) => /\d/.test(part) && /[A-Za-z]/.test(part))
  );
}

function isSecretString(key: string, value: string): boolean {
  if (AUTHORIZATION_SCHEME.test(value)) return true;
  if (ADDRESS_OR_PATH.test(value) || isPlaceholderValue(value)) return false;
  return secretKeyStrength(key) !== null || KEY_ENDS_IN_SECRET.test(key) || looksRandom(value);
}

function stringsIn(value: unknown, key: string): string[] {
  if (typeof value === "string") {
    return isSecretString(key, value) ? [value, value.replace(AUTHORIZATION_SCHEME, "")] : [];
  }
  if (typeof value !== "object" || value === null) return [];
  const isList: boolean = Array.isArray(value);
  return Object.entries(value).flatMap(([name, inner]) => stringsIn(inner, isList ? key : name));
}

function partsOfSecret(value: string): string[] {
  try {
    return [value, ...stringsIn(JSON.parse(value), "")];
  } catch {
    return [value];
  }
}

function secretNamesByForm(secrets: Readonly<Record<string, string>>): Map<string, string> {
  const names = new Map<string, string>();
  for (const [name, stored] of Object.entries(secrets)) {
    for (const value of partsOfSecret(stored)) {
      if (value.length < MIN_SECRET_CHARS) continue;
      for (const form of encodingsOf(value)) if (!names.has(form)) names.set(form, name);
    }
  }
  return names;
}

function secretRules(secrets: Readonly<Record<string, string>>): Rule[] {
  const nameByForm = secretNamesByForm(secrets);
  const pattern = alternation(nameByForm.keys(), { flags: "g", isWholeWord: false });
  if (pattern === null) return [];
  return [
    wholeMatch("secret", pattern, {
      keyOf: (form: string): string => nameByForm.get(form) ?? form,
    }),
  ];
}

function peopleRules(identities: readonly string[]): Rule[] {
  const names = identities
    .map((identity) => identity.trim())
    .filter((identity) => identity.length >= MIN_NAME_CHARS);
  const pattern = alternation(names, { flags: "gi", isWholeWord: true });
  return pattern === null ? [] : [wholeMatch("name", pattern, { keyOf: lowered })];
}

function hostRules(host: string): Rule[] {
  if (host.length < MIN_NAME_CHARS || host.toLowerCase() === "localhost") return [];
  const pattern = alternation([host], { flags: "gi", isWholeWord: true });
  return pattern === null ? [] : [wholeMatch("host", pattern, { keyOf: lowered })];
}

function spanFound(kind: RedactionKind, found: Found): Span {
  return { ...found, kind, priority: OVERLAP_PRIORITY[kind] };
}

function collectSpans(text: string, rule: Rule, spans: Span[]): void {
  const { pattern, spanOf, kind, retriesRefused } = rule;
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const found = spanOf(match);
    if (found) spans.push(spanFound(kind, found));
    else if (retriesRefused) pattern.lastIndex = match.index + 1;
  }
}

function isFree(taken: Uint8Array, { start, end }: Span): boolean {
  for (let i = start; i < end; i++) if (taken[i] !== 0) return false;
  return true;
}

function nonOverlapping(spans: Span[], length: number): Span[] {
  spans.sort(
    (first, second) =>
      first.priority - second.priority ||
      first.start - second.start ||
      second.end - second.start - (first.end - first.start),
  );
  const taken = new Uint8Array(length);
  const kept: Span[] = [];
  for (const span of spans) {
    if (!isFree(taken, span)) continue;
    taken.fill(1, span.start, span.end);
    kept.push(span);
  }
  return kept.sort((first, second) => first.start - second.start);
}

function joined(spans: Span[]): { start: number; end: number }[] {
  spans.sort((first, second) => first.start - second.start);
  const runs: { start: number; end: number }[] = [];
  for (const { start, end } of spans) {
    const last: { start: number; end: number } | undefined = runs.at(-1);
    if (last && start < last.end) last.end = Math.max(last.end, end);
    else runs.push({ start, end });
  }
  return runs;
}

function credentialSpans(content: string, secrets: Readonly<Record<string, string>>): Span[] {
  const spans: Span[] = [];
  const rules: readonly Rule[] = [
    wholeMatch("credential", TOKEN_PATTERN),
    ...secretRules(secrets),
    ...CREDENTIAL_RULES,
  ];
  for (const rule of rules) collectSpans(content, rule, spans);
  return spans;
}

export function holdsCredential(
  content: string,
  secrets: Readonly<Record<string, string>> = {},
): boolean {
  return credentialSpans(content, secrets).length > 0;
}

const SHORTEST_SECRET_IN_PROSE: number = 6;

function isSecretInProse(content: string, start: number, end: number): boolean {
  const value: string = content.slice(start, end);
  if (/["']/.test(content.charAt(start - 1))) return true;
  if (/^\d{8,}$/.test(value)) return true;
  return (
    value.length >= SHORTEST_SECRET_IN_PROSE &&
    /\p{L}/u.test(value) &&
    /\d|[!@#$%^*+=~|]./.test(value)
  );
}

export function redactTokens(
  content: string,
  secrets: Readonly<Record<string, string>> = {},
): string {
  const spans: Span[] = credentialSpans(content, secrets);
  findSecretAssignments(content, (start: number, end: number): void => {
    if (!isSecretInProse(content, start, end)) return;
    spans.push(spanFound("credential", { start, end, key: "" }));
  });
  if (spans.length === 0) return content;
  let redacted: string = "";
  let position: number = 0;
  for (const { start, end } of joined(spans)) {
    redacted += `${content.slice(position, start)}[redacted]`;
    position = end;
  }
  return redacted + content.slice(position);
}

export class Redactor {
  private readonly rules: readonly Rule[];
  private readonly numberByValue: Map<string, number> = new Map<string, number>();
  private readonly lastNumberByKind: Map<string, number> = new Map<string, number>();
  private readonly replacementCounts: RedactionCounts = {};

  constructor(context: RedactContext = {}) {
    this.rules = [
      ...secretRules(context.secrets ?? {}),
      ...CREDENTIAL_RULES,
      ...PERSONAL_RULES,
      ...peopleRules(context.identities ?? []),
      ...hostRules(context.host?.trim() ?? ""),
    ];
  }

  get counts(): RedactionCounts {
    return { ...this.replacementCounts };
  }

  redact(text: string): string {
    if (text === "") return text;
    const spans = this.find(text);
    if (spans.length === 0) return text;
    let redacted = "";
    let position = 0;
    for (const span of spans) {
      redacted += text.slice(position, span.start) + this.placeholder(span);
      position = span.end;
    }
    return redacted + text.slice(position);
  }

  private placeholder({ kind, key }: Span): string {
    this.replacementCounts[kind] = (this.replacementCounts[kind] ?? 0) + 1;
    if (kind === "secret") return `[secret:${key}]`;
    if (kind === "path") return "~";
    return `[${kind}-${this.numberOf(kind, key)}]`;
  }

  private numberOf(kind: RedactionKind, key: string): number {
    const value = `${kind}:${key}`;
    let number = this.numberByValue.get(value);
    if (number === undefined) {
      number = (this.lastNumberByKind.get(kind) ?? 0) + 1;
      this.lastNumberByKind.set(kind, number);
      this.numberByValue.set(value, number);
    }
    return number;
  }

  private find(text: string): Span[] {
    const spans: Span[] = [];
    for (const rule of this.rules) collectSpans(text, rule, spans);
    findSecretAssignments(text, (start: number, end: number): void => {
      spans.push(spanFound("credential", { start, end, key: text.slice(start, end) }));
    });
    return nonOverlapping(spans, text.length);
  }
}

export function redact(
  text: string,
  context: RedactContext = {},
): { text: string; counts: RedactionCounts } {
  const redactor = new Redactor(context);
  const redacted = redactor.redact(text);
  return { text: redacted, counts: redactor.counts };
}
