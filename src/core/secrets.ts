import { readFileSync } from "node:fs";
import path from "node:path";
import { errorText } from "../std/errors.ts";
import { fileStamp, writeJson } from "../std/files.ts";
import { isRecord, isStringMap } from "../std/values.ts";
import type { SecretRow } from "./wire.ts";

export const SECRETS_FILE: string = "secrets.json";

const SECRETS_FORMAT: number = 1;
const PROBE_TIMEOUT_MS: number = 20_000;

export class SecretError extends Error {}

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

const checkSlackWebhook: SecretCheck = prefixed(
  "https://hooks.slack.com/services/",
  "a Slack incoming webhook",
);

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
}

interface SetOptions {
  readonly verified?: boolean;
}

type Listener = (name: string, value: string | null) => void;

function parseEntry(saved: unknown): Entry | null {
  if (!isRecord(saved) || typeof saved.value !== "string") return null;
  return {
    value: saved.value,
    updatedAt: typeof saved.updatedAt === "string" ? saved.updatedAt : "",
    verifiedAt: typeof saved.verifiedAt === "string" ? saved.verifiedAt : null,
  };
}

function entriesOf(section: unknown): [string, unknown][] {
  return isRecord(section) ? Object.entries(section) : [];
}

function parseData(file: string): SecretsData {
  let contents: unknown;
  try {
    contents = JSON.parse(readFileSync(file, "utf-8"));
  } catch (error) {
    throw new SecretError(`${file} is not readable JSON (${errorText(error)}): fix or remove it`);
  }
  if (!isRecord(contents) || contents.version !== SECRETS_FORMAT) {
    throw new SecretError(`${file}: expected {"version": 1, "secrets": {…}}`);
  }
  const data: SecretsData = { secrets: new Map(), unreadable: new Map() };
  for (const [name, saved] of entriesOf(contents.secrets)) {
    const entry = parseEntry(saved);
    if (entry !== null) data.secrets.set(name, entry);
  }
  for (const [name, markedAt] of entriesOf(contents.unreadable)) {
    if (typeof markedAt === "string") data.unreadable.set(name, markedAt);
  }
  return data;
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
  private data: SecretsData = { secrets: new Map(), unreadable: new Map() };
  private readStamp: string | null = null;
  private announced: Map<string, string> = new Map();
  private readonly listeners: Map<string, Set<Listener>> = new Map();

  constructor(file: string) {
    this.file = file;
    this.read();
    this.announced = this.values();
  }

  static inHome(dir: string): Secrets {
    return new Secrets(path.join(dir, SECRETS_FILE));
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
    this.sync();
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
    this.sync();
    if (!this.data.secrets.delete(name)) return false;
    this.write();
    this.announce();
    return true;
  }

  markUnreadable(name: string, markedAt: string = new Date().toISOString()): void {
    this.knownOrThrow(name);
    this.sync();
    this.data.unreadable.set(name, markedAt);
    this.write();
  }

  needsReset(name: string): boolean {
    this.sync();
    return this.data.unreadable.has(name);
  }

  rename(from: string, newName: string): boolean {
    this.knownOrThrow(newName);
    this.sync();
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
    this.data =
      this.readStamp === null
        ? { secrets: new Map(), unreadable: new Map() }
        : parseData(this.file);
  }

  private sync(): void {
    if (fileStamp(this.file) !== this.readStamp) this.read();
  }

  private write(): void {
    const body = {
      version: SECRETS_FORMAT,
      secrets: Object.fromEntries(this.data.secrets),
      ...(this.data.unreadable.size > 0
        ? { unreadable: Object.fromEntries(this.data.unreadable) }
        : {}),
    };
    writeJson(this.file, body, { mode: 0o600 });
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
