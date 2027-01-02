import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, linkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { errorText } from "../std/errors.ts";
import { fileStamp, writeJson } from "../std/files.ts";
import type { KeyKeeper } from "../std/seal.ts";
import { isRecord, isStringMap } from "../std/values.ts";
import type { SecretRow } from "./wire.ts";

export const SECRETS_FILE: string = "secrets.json";

export const SECRET_KEY_FILE: string = "secrets.key";

const PLAIN_FORMAT: number = 1;
const SEALED_FORMAT: number = 2;
const CIPHER: "aes-256-gcm" = "aes-256-gcm";
const DATA_KEY_BYTES: number = 32;
const NONCE_BYTES: number = 12;
const TAG_BYTES: number = 16;
const OWNER_ONLY_FILE_MODE: number = 0o600;
const PROBE_TIMEOUT_MS: number = 20_000;

export class SecretError extends Error {}

const timeTag = (): string => new Date().toISOString().replace(/[:.]/g, "-");

function sealValue(key: Buffer, name: string, value: string): string {
  const nonce: Buffer = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER, key, nonce);
  cipher.setAAD(Buffer.from(name, "utf-8"));
  const sealed: Buffer = Buffer.concat([cipher.update(value, "utf-8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), sealed]).toString("base64");
}

function openValue(key: Buffer, name: string, sealed: string): string | null {
  const bytes: Buffer = Buffer.from(sealed, "base64");
  if (bytes.length < NONCE_BYTES + TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv(CIPHER, key, bytes.subarray(0, NONCE_BYTES));
    decipher.setAAD(Buffer.from(name, "utf-8"));
    decipher.setAuthTag(bytes.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
    const opened: Buffer = Buffer.concat([
      decipher.update(bytes.subarray(NONCE_BYTES + TAG_BYTES)),
      decipher.final(),
    ]);
    return opened.toString("utf-8");
  } catch {
    return null;
  }
}

export interface KeyState {
  readonly key: Buffer | null;
  readonly locked: string | null;
}

export const PLAIN_STORE: KeyState = { key: null, locked: null };

async function keptKey(file: string, keeper: KeyKeeper): Promise<KeyState | null> {
  if (!existsSync(file)) return null;
  try {
    const sealed: Buffer = Buffer.from(readFileSync(file, "utf-8").trim(), "base64");
    const key: Buffer = await keeper.unseal(sealed);
    if (key.length !== DATA_KEY_BYTES) throw new Error("it does not hold a key");
    return { key, locked: null };
  } catch (error) {
    return {
      key: null,
      locked:
        `the kept keys do not open: ${file} is not for this account on this machine, or the system would not read it now (${errorText(error)}). ` +
        "Nothing was changed. If this folder came from another computer or account, remove that file and set the keys again.",
    };
  }
}

const isAlreadyThere = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "EEXIST";

function publishedAsNew(file: string, text: string): boolean {
  const temporary: string = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(temporary, text, { mode: OWNER_ONLY_FILE_MODE });
  try {
    try {
      linkSync(temporary, file);
    } catch (error) {
      if (isAlreadyThere(error)) return false;
      writeFileSync(file, text, { flag: "wx", mode: OWNER_ONLY_FILE_MODE });
    }
    return true;
  } catch (error) {
    if (isAlreadyThere(error)) return false;
    throw error;
  } finally {
    rmSync(temporary, { force: true });
  }
}

export async function openSecretKey(dir: string, keeper: KeyKeeper): Promise<KeyState> {
  const file: string = path.join(dir, SECRET_KEY_FILE);
  const kept: KeyState | null = await keptKey(file, keeper);
  if (kept !== null) return kept;
  const key: Buffer = randomBytes(DATA_KEY_BYTES);
  try {
    const sealed: Buffer = await keeper.seal(key);
    if (publishedAsNew(file, `${sealed.toString("base64")}\n`)) return { key, locked: null };
    return (await keptKey(file, keeper)) ?? PLAIN_STORE;
  } catch (error) {
    console.error(
      `secrets: the values in ${dir} stay unencrypted, because this system would not keep their key (${errorText(error)})`,
    );
    return PLAIN_STORE;
  }
}

export type SecretCheck = (value: string, fetchFn: typeof fetch) => Promise<void>;

export interface KnownSecret {
  readonly label: string;
  readonly where: string | null;
  readonly scoped?: boolean;
  readonly check?: SecretCheck;
  readonly remote?: boolean;
}

interface KeyProbe {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly provider: string;
}

async function probeKey(
  { url, headers, provider }: KeyProbe,
  fetchFn: typeof fetch,
): Promise<void> {
  const response = await fetchFn(url, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  await response.body?.cancel();
  if (!response.ok) {
    throw new SecretError(`${provider} rejected the key (HTTP ${response.status})`);
  }
}

function requireOneWord(value: string): void {
  if (value === "" || /\s/.test(value)) {
    throw new SecretError("a value without whitespace is expected");
  }
}

const checkAnthropicKey: SecretCheck = async (
  value: string,
  fetchFn: typeof fetch,
): Promise<void> => {
  if (!value.startsWith("sk-ant-")) {
    throw new SecretError("not an Anthropic API key (expected sk-ant-…)");
  }
  await probeKey(
    {
      url: "https://api.anthropic.com/v1/models?limit=1",
      headers: { "x-api-key": value, "anthropic-version": "2023-06-01" },
      provider: "Anthropic",
    },
    fetchFn,
  );
};

const checkGoogleKey: SecretCheck = async (value: string, fetchFn: typeof fetch): Promise<void> => {
  requireOneWord(value);
  await probeKey(
    {
      url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
      headers: { "x-goog-api-key": value },
      provider: "Google",
    },
    fetchFn,
  );
};

const checkOpenaiKey: SecretCheck = async (value: string, fetchFn: typeof fetch): Promise<void> => {
  requireOneWord(value);
  if (!value.startsWith("sk-")) throw new SecretError("not an OpenAI API key (expected sk-…)");
  await probeKey(
    {
      url: "https://api.openai.com/v1/models",
      headers: { authorization: `Bearer ${value}` },
      provider: "OpenAI",
    },
    fetchFn,
  );
};

function parsedJson(value: string, refusal: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new SecretError(refusal);
  }
}

const checkStringMap: SecretCheck = async (value: string): Promise<void> => {
  const parsed = parsedJson(
    value,
    'a JSON object of strings is expected, like {"Authorization": "Bearer …"}',
  );
  if (!isStringMap(parsed)) {
    throw new SecretError("a JSON object whose values are all strings is expected");
  }
};

const checkTokenCache: SecretCheck = async (value: string): Promise<void> => {
  const parsed = parsedJson(value, "a token cache (JSON) is expected");
  if (!isRecord(parsed) || typeof parsed.refresh_token !== "string") {
    throw new SecretError("a token cache with a refresh_token is expected");
  }
};

const prefixed =
  (prefix: string, kind: string): SecretCheck =>
  async (value: string): Promise<void> => {
    requireOneWord(value);
    if (!value.startsWith(prefix)) throw new SecretError(`not ${kind} (expected ${prefix}…)`);
  };

const checkOneWord: SecretCheck = async (value: string): Promise<void> => requireOneWord(value);

const ACCESS_KEY_MIN_CHARACTERS: number = 32;

const checkAccessKey: SecretCheck = async (value: string): Promise<void> => {
  requireOneWord(value);
  if (value.length < ACCESS_KEY_MIN_CHARACTERS) {
    throw new SecretError(`a key of ${ACCESS_KEY_MIN_CHARACTERS} characters or more is expected`);
  }
};

const checkSlackWebhook: SecretCheck = prefixed(
  "https://hooks.slack.com/services/",
  "a Slack incoming webhook",
);

const BASE64URL_32: RegExp = /^[A-Za-z0-9_-]{43}$/;

const checkBase64url32: SecretCheck = async (value: string): Promise<void> => {
  if (!BASE64URL_32.test(value)) {
    throw new SecretError("a base64url-encoded 32-byte key is expected");
  }
  const decoded: Buffer = Buffer.from(value, "base64url");
  if (decoded.byteLength !== DATA_KEY_BYTES || decoded.toString("base64url") !== value) {
    throw new SecretError("a base64url-encoded 32-byte key is expected");
  }
};

export const KNOWN: Readonly<Record<string, KnownSecret>> = {
  "anthropic.api_key": {
    label: "Anthropic API key",
    where: "/login anthropic api-key <key>",
    check: checkAnthropicKey,
    remote: true,
  },
  "openai.api_key": {
    label: "OpenAI API key",
    where: "/login openai api-key <key>",
    check: checkOpenaiKey,
    remote: true,
  },
  "google.api_key": {
    label: "Google API key (Gemini)",
    where: "/login google api-key <key>",
    check: checkGoogleKey,
    remote: true,
  },
  "github.token": {
    label: "GitHub token",
    where: "/git github <token> [url]",
    check: checkOneWord,
  },
  "gitlab.token": {
    label: "GitLab token",
    where: "/git gitlab <token> [url]",
    check: checkOneWord,
  },
  "telegram.token": {
    label: "Telegram bot token",
    where: "/telegram token <token>",
    check: checkOneWord,
  },
  "discord.token": {
    label: "Discord bot token",
    where: "/discord token <token>",
    check: checkOneWord,
  },
  "slack.bot_token": {
    label: "Slack bot token",
    where: "/slack token <xapp-…> <xoxb-…>",
    check: prefixed("xoxb-", "a Slack bot token"),
  },
  "slack.app_token": {
    label: "Slack app-level token",
    where: "/slack token <xapp-…> <xoxb-…>",
    check: prefixed("xapp-", "a Slack app-level token"),
  },
  "gmail.client_secret": {
    label: "Gmail client secret",
    where: "/inbox gmail <client-id> <client-secret>",
    check: checkOneWord,
  },
  "inbox.slack_webhook": {
    label: "Slack webhook of the inbox digest",
    where: "/inbox slack <webhook url>",
    check: checkSlackWebhook,
  },
  "inbox.mcp_headers": {
    label: "Headers of the inbox's MCP server",
    where: null,
    check: checkStringMap,
  },
  "inbox.mcp_env": {
    label: "Environment of the inbox's MCP server",
    where: null,
    check: checkStringMap,
  },
  "mcp.headers": {
    label: "Headers of an MCP server",
    where: null,
    scoped: true,
    check: checkStringMap,
  },
  "mcp.env": {
    label: "Environment of an MCP server",
    where: null,
    scoped: true,
    check: checkStringMap,
  },
  "outlook.oauth": {
    label: "Outlook sign-in (token cache)",
    where: "/inbox login outlook",
    check: checkTokenCache,
  },
  "gmail.oauth": {
    label: "Gmail sign-in (token cache)",
    where: "/inbox login gmail",
    check: checkTokenCache,
  },
  "routines.slack_webhook": {
    label: "Slack webhook of a routine",
    where: "/routine slack <id> <webhook url>",
    scoped: true,
    check: checkSlackWebhook,
  },
  "local.access_key": {
    label: "This computer's key",
    where: "luxebots, at its first start",
    check: checkAccessKey,
  },
  "mobile.device_key": {
    label: "Mobile device E2E key",
    where: "/mobile pair",
    scoped: true,
    check: checkBase64url32,
  },
};

const NAME_PATTERN: RegExp = /^[a-z][a-z0-9_]*\.[a-z0-9_]+(?::[^\s:][^\s]*)?$/;

const unscopedName = (name: string): string => name.split(":", 1)[0];

export const knownNames = (): string[] =>
  Object.entries(KNOWN).map(([name, known]) => (known.scoped ? `${name}:<scope>` : name));

interface Entry {
  readonly value: string;
  readonly updatedAt: string;
  readonly verifiedAt: string | null;
}

interface SecretsData {
  readonly secrets: Map<string, Entry>;
  readonly unreadable: Map<string, string>;
  readonly format: number;
  readonly holdsUnopened: boolean;
}

const emptyData = (): SecretsData => ({
  secrets: new Map(),
  unreadable: new Map(),
  format: PLAIN_FORMAT,
  holdsUnopened: false,
});

interface SetOptions {
  readonly verified?: boolean;
}

type Listener = (name: string, value: string | null) => void;

function savedValue(
  name: string,
  saved: Record<string, unknown>,
  key: Buffer | null,
): string | null {
  if (typeof saved.value === "string") return saved.value;
  return typeof saved.sealed === "string" && key !== null
    ? openValue(key, name, saved.sealed)
    : null;
}

function entriesOf(section: unknown): [string, unknown][] {
  return isRecord(section) ? Object.entries(section) : [];
}

function parsedContents(file: string): Record<string, unknown> {
  let contents: unknown;
  try {
    contents = JSON.parse(readFileSync(file, "utf-8"));
  } catch {
    throw new SecretError(`${file} is not readable JSON: fix or remove it`);
  }
  const isKnownFormat: boolean =
    isRecord(contents) && (contents.version === PLAIN_FORMAT || contents.version === SEALED_FORMAT);
  if (!isRecord(contents) || !isKnownFormat) {
    throw new SecretError(`${file}: expected {"version": 1 or 2, "secrets": {…}}`);
  }
  return contents;
}

interface SavedSecrets {
  readonly secrets: Map<string, Entry>;
  readonly unopened: string[];
}

function savedSecrets(section: unknown, key: Buffer | null): SavedSecrets {
  const secrets: Map<string, Entry> = new Map();
  const unopened: string[] = [];
  for (const [name, saved] of entriesOf(section)) {
    if (!isRecord(saved)) continue;
    const value: string | null = savedValue(name, saved, key);
    if (value === null) {
      if (typeof saved.sealed === "string") unopened.push(name);
      continue;
    }
    secrets.set(name, {
      value,
      updatedAt: typeof saved.updatedAt === "string" ? saved.updatedAt : "",
      verifiedAt: typeof saved.verifiedAt === "string" ? saved.verifiedAt : null,
    });
  }
  return { secrets, unopened };
}

function parseData(file: string, key: Buffer | null): SecretsData {
  const contents: Record<string, unknown> = parsedContents(file);
  const { secrets, unopened }: SavedSecrets = savedSecrets(contents.secrets, key);
  const unreadable: Map<string, string> = new Map();
  for (const [name, markedAt] of entriesOf(contents.unreadable)) {
    if (typeof markedAt === "string") unreadable.set(name, markedAt);
  }
  const foundAt: string = new Date().toISOString();
  for (const name of unopened) {
    if (!unreadable.has(name)) unreadable.set(name, foundAt);
  }
  return {
    secrets,
    unreadable,
    format: contents.version === SEALED_FORMAT ? SEALED_FORMAT : PLAIN_FORMAT,
    holdsUnopened: unopened.length > 0,
  };
}

function notify(listeners: Iterable<Listener>, name: string, value: string | null): void {
  for (const listener of [...listeners]) {
    try {
      listener(name, value);
    } catch (error) {
      console.error(`secrets: a listener of ${name} failed: ${errorText(error)}`);
    }
  }
}

function rowOf(name: string, data: SecretsData): SecretRow {
  const entry = data.secrets.get(name);
  const known: KnownSecret | undefined = KNOWN[unscopedName(name)];
  const scope = name.includes(":") ? name.slice(name.indexOf(":")) : "";
  return {
    name,
    label: known ? `${known.label}${scope}` : name,
    set: entry !== undefined,
    updatedAt: entry?.updatedAt || null,
    verifiedAt: entry?.verifiedAt ?? null,
    where: known?.where ?? null,
    needsReset: data.unreadable.has(name),
  };
}

export class Secrets {
  readonly file: string;
  private readonly key: Buffer | null;
  private readonly locked: string | null;
  private data: SecretsData = emptyData();
  private readStamp: string | null = null;
  private announced: Map<string, string> = new Map();
  private readonly listeners: Map<string, Set<Listener>> = new Map();

  constructor(file: string, opened: KeyState = PLAIN_STORE) {
    this.file = file;
    this.key = opened.key;
    this.locked = opened.locked;
    this.read();
    this.announced = this.values();
  }

  static inHome(dir: string, opened: KeyState = PLAIN_STORE): Secrets {
    return new Secrets(path.join(dir, SECRETS_FILE), opened);
  }

  get isSealedOnDisk(): boolean {
    this.sync();
    return this.readStamp !== null && this.data.format === SEALED_FORMAT;
  }

  sealAtRest(): boolean {
    this.sync();
    const isPlainOnDisk: boolean = this.readStamp !== null && this.data.format === PLAIN_FORMAT;
    if (this.key === null || !isPlainOnDisk) return false;
    this.write();
    return true;
  }

  knownOrThrow(name: string): KnownSecret {
    const known: KnownSecret | undefined = KNOWN[unscopedName(name)];
    if (
      !NAME_PATTERN.test(name) ||
      known === undefined ||
      Boolean(known.scoped) !== name.includes(":")
    ) {
      throw new SecretError(`unknown secret ${name}; known: ${knownNames().join(", ")}`);
    }
    return known;
  }

  has(name: string): boolean {
    this.sync();
    return this.data.secrets.has(name);
  }

  get(name: string): string | null {
    this.sync();
    return this.data.secrets.get(name)?.value ?? null;
  }

  redactable(): Record<string, string> {
    this.sync();
    return Object.fromEntries(this.values());
  }

  setAll(values: Readonly<Record<string, string>>, options: SetOptions = {}): void {
    for (const [name, value] of Object.entries(values)) {
      this.knownOrThrow(name);
      if (value === "") {
        throw new SecretError(`${name}: an empty value is no secret (drop it instead)`);
      }
    }
    this.syncToWrite();
    const updatedAt = new Date().toISOString();
    const verifiedAt = options.verified ? updatedAt : null;
    for (const [name, value] of Object.entries(values)) {
      this.data.secrets.set(name, { value, updatedAt, verifiedAt });
      this.data.unreadable.delete(name);
    }
    this.write();
    this.announce();
  }

  set(name: string, value: string, options: SetOptions = {}): void {
    this.setAll({ [name]: value }, options);
  }

  async validate(name: string, value: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
    const { check, remote } = this.knownOrThrow(name);
    await check?.(value, fetchFn);
    return check !== undefined && remote === true;
  }

  async put(
    name: string,
    value: string,
    options: { check?: boolean; fetchFn?: typeof fetch } = {},
  ): Promise<void> {
    const verified =
      options.check === false ? false : await this.validate(name, value, options.fetchFn);
    this.set(name, value, { verified });
  }

  drop(name: string): boolean {
    this.syncToWrite();
    if (!this.data.secrets.delete(name)) return false;
    this.write();
    this.announce();
    return true;
  }

  markUnreadable(name: string, markedAt: string = new Date().toISOString()): void {
    this.knownOrThrow(name);
    this.syncToWrite();
    this.data.unreadable.set(name, markedAt);
    this.write();
  }

  needsReset(name: string): boolean {
    this.sync();
    return this.data.unreadable.has(name);
  }

  rename(from: string, newName: string): boolean {
    this.knownOrThrow(newName);
    this.syncToWrite();
    const entry = this.data.secrets.get(from);
    const markedAt = this.data.unreadable.get(from);
    if (entry === undefined && markedAt === undefined) return false;
    if (!this.data.secrets.has(newName)) {
      if (entry !== undefined) this.data.secrets.set(newName, entry);
      if (markedAt !== undefined) this.data.unreadable.set(newName, markedAt);
    }
    this.data.secrets.delete(from);
    this.data.unreadable.delete(from);
    this.write();
    this.announce();
    return true;
  }

  scopes(base: string): string[] {
    this.sync();
    return [...this.data.secrets.keys()]
      .filter((name) => unscopedName(name) === base && name.includes(":"))
      .map((name) => name.slice(base.length + 1));
  }

  list(): SecretRow[] {
    this.sync();
    const unscoped = Object.entries(KNOWN)
      .filter(([, known]) => !known.scoped)
      .map(([name]) => name);
    const names = new Set([
      ...unscoped,
      ...this.data.secrets.keys(),
      ...this.data.unreadable.keys(),
    ]);
    return [...names].map((name) => rowOf(name, this.data));
  }

  refresh(): void {
    this.sync();
    this.announce();
  }

  onChange(name: string, listener: Listener): () => void {
    const registered = this.listeners.get(name) ?? new Set<Listener>();
    registered.add(listener);
    this.listeners.set(name, registered);
    return (): void => void registered.delete(listener);
  }

  private values(): Map<string, string> {
    return new Map([...this.data.secrets].map(([name, entry]) => [name, entry.value]));
  }

  private read(): void {
    this.readStamp = fileStamp(this.file);
    this.data = this.readStamp === null ? emptyData() : parseData(this.file, this.key);
  }

  private syncToWrite(): void {
    if (this.locked !== null) throw new SecretError(this.locked);
    this.sync();
  }

  private sync(): void {
    if (fileStamp(this.file) !== this.readStamp) this.read();
  }

  private savedEntry(name: string, entry: Entry): Record<string, string | null> {
    if (this.key === null) return { ...entry };
    return {
      sealed: sealValue(this.key, name, entry.value),
      updatedAt: entry.updatedAt,
      verifiedAt: entry.verifiedAt,
    };
  }

  private write(): void {
    if (this.data.holdsUnopened) copyFileSync(this.file, `${this.file}.unopened-${timeTag()}`);
    const format: number = this.key === null ? PLAIN_FORMAT : SEALED_FORMAT;
    const body = {
      version: format,
      secrets: Object.fromEntries(
        [...this.data.secrets].map(([name, entry]) => [name, this.savedEntry(name, entry)]),
      ),
      ...(this.data.unreadable.size > 0
        ? { unreadable: Object.fromEntries(this.data.unreadable) }
        : {}),
    };
    writeJson(this.file, body, { mode: OWNER_ONLY_FILE_MODE });
    this.data = { ...this.data, format, holdsUnopened: false };
    this.readStamp = fileStamp(this.file);
  }

  private announce(): void {
    const before = this.announced;
    const now = this.values();
    this.announced = now;
    for (const name of new Set([...before.keys(), ...now.keys()])) {
      const value = now.get(name) ?? null;
      if (value === (before.get(name) ?? null)) continue;
      notify(this.listeners.get(name) ?? [], name, value);
      notify(this.listeners.get("*") ?? [], name, value);
    }
  }
}
