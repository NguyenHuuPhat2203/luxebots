/**
 * Every credential luxebots keeps, in one file: `<home>/secrets.json`, plain JSON written with
 * mode 0600 inside the home that `sealHome` closes to other accounts (luxebots' file tools deny
 * agents the home). Nothing here is encrypted.
 *
 * The one exception is a Claude *subscription* login: Claude Code keeps that in its own config
 * dir (`<home>/claude`), and the account card lists it read-only.
 *
 * A name is `<area>.<key>` in lower case, plus `:<scope>` for the few that exist once per
 * something (`routines.slack_webhook:<project>:<routine>`). `KNOWN` is the one table of the
 * names: its label, where a human sets it, and how a value is checked. `get` answers from a
 * cache that is dropped when the file's mtime or size changes; `refresh` is what the server calls
 * on its clock to tell the `on` listeners about every name whose value changed, whoever wrote it.
 * It imports `std/compat` and node builtins only, so every other consumer may use it.
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { writeJson } from "../std/compat.ts";

/** What `<home>/secrets.json` is called. */
export const SECRETS_FILE = "secrets.json";

/** A name that is not known, a value that is refused, or a file that is broken. */
export class SecretError extends Error {}

/** Checks a value before it is kept; throws a `SecretError` that says why it is refused. */
export type SecretCheck = (value: string, fetchFn: typeof fetch) => Promise<void>;

export interface KnownSecret {
  /** what a screen calls it */
  readonly label: string;
  /** the command that sets it when it has a flow of its own; null: the Keys & tokens card (or `luxebots secret set`) does */
  readonly where: string | null;
  /** it exists once for each scope (`<name>:<scope>`) */
  readonly scoped?: boolean;
  readonly check?: SecretCheck;
  /** `check` asks the provider, so a value that passes it is `verified`; else it only looks at the value's shape */
  readonly remote?: boolean;
}

/** One cheap authenticated call; never echoes the key. */
async function call(
  url: string,
  headers: Record<string, string>,
  whose: string,
  fetchFn: typeof fetch,
): Promise<void> {
  const res = await fetchFn(url, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  await res.body?.cancel();
  if (!res.ok) throw new SecretError(`${whose} rejected the key (HTTP ${res.status})`);
}

const oneLine = (value: string): void => {
  if (value === "" || /\s/.test(value)) {
    throw new SecretError("a value without whitespace is expected");
  }
};

const anthropic: SecretCheck = async (value, fetchFn) => {
  if (!value.startsWith("sk-ant-")) {
    throw new SecretError("not an Anthropic API key (expected sk-ant-…)");
  }
  await call(
    "https://api.anthropic.com/v1/models?limit=1",
    { "x-api-key": value, "anthropic-version": "2023-06-01" },
    "Anthropic",
    fetchFn,
  );
};

const google: SecretCheck = async (value, fetchFn) => {
  oneLine(value);
  await call(
    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
    { "x-goog-api-key": value },
    "Google",
    fetchFn,
  );
};

const openai: SecretCheck = async (value, fetchFn) => {
  oneLine(value);
  if (!value.startsWith("sk-")) throw new SecretError("not an OpenAI API key (expected sk-…)");
  await call(
    "https://api.openai.com/v1/models",
    { authorization: `Bearer ${value}` },
    "OpenAI",
    fetchFn,
  );
};

/** A JSON object whose values are strings (MCP headers, an MCP server's environment). */
const stringMap: SecretCheck = async (value) => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new SecretError(
      'a JSON object of strings is expected, like {"Authorization": "Bearer …"}',
    );
  }
  const ok =
    typeof parsed === "object" &&
    parsed !== null &&
    !Array.isArray(parsed) &&
    Object.values(parsed).every((v) => typeof v === "string");
  if (!ok) throw new SecretError("a JSON object whose values are all strings is expected");
};

/** A sign-in's token cache: a JSON object with a refresh token. */
const tokenCache: SecretCheck = async (value) => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new SecretError("a token cache (JSON) is expected");
  }
  const refresh =
    typeof parsed === "object" && parsed !== null && "refresh_token" in parsed
      ? parsed.refresh_token
      : undefined;
  if (typeof refresh !== "string") {
    throw new SecretError("a token cache with a refresh_token is expected");
  }
};

const prefixed =
  (start: string, what: string): SecretCheck =>
  async (value) => {
    oneLine(value);
    if (!value.startsWith(start)) throw new SecretError(`not ${what} (expected ${start}…)`);
  };

const plain: SecretCheck = async (value) => oneLine(value);

const BASE64URL_32 = /^[A-Za-z0-9_-]{43}$/;

/** A canonical unpadded base64url-encoded 32-byte key (AES-256 mobile device key). */
const base64url32: SecretCheck = async (value) => {
  if (!BASE64URL_32.test(value)) {
    throw new SecretError("a base64url-encoded 32-byte key is expected");
  }
  const decoded = Buffer.from(value, "base64url");
  if (decoded.byteLength !== 32 || decoded.toString("base64url") !== value) {
    throw new SecretError("a base64url-encoded 32-byte key is expected");
  }
};

/** Every name luxebots keeps, by name without its scope. */
export const KNOWN: Readonly<Record<string, KnownSecret>> = {
  "anthropic.api_key": {
    label: "Anthropic API key",
    where: "/login anthropic api-key <key>",
    check: anthropic,
    remote: true,
  },
  "openai.api_key": {
    label: "OpenAI API key",
    where: "/login openai api-key <key>",
    check: openai,
    remote: true,
  },
  "google.api_key": {
    label: "Google API key (Gemini)",
    where: "/login google api-key <key>",
    check: google,
    remote: true,
  },
  "github.token": { label: "GitHub token", where: "/git github <token> [url]", check: plain },
  "gitlab.token": { label: "GitLab token", where: "/git gitlab <token> [url]", check: plain },
  "telegram.token": { label: "Telegram bot token", where: "/telegram token <token>", check: plain },
  "discord.token": { label: "Discord bot token", where: "/discord token <token>", check: plain },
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
    check: plain,
  },
  "inbox.slack_webhook": {
    label: "Slack webhook of the inbox digest",
    where: "/inbox slack <webhook url>",
    check: prefixed("https://hooks.slack.com/services/", "a Slack incoming webhook"),
  },
  "inbox.mcp_headers": {
    label: "Headers of the inbox's MCP server",
    where: null,
    check: stringMap,
  },
  "inbox.mcp_env": {
    label: "Environment of the inbox's MCP server",
    where: null,
    check: stringMap,
  },
  "mcp.headers": {
    label: "Headers of an MCP server",
    where: null,
    scoped: true,
    check: stringMap,
  },
  "mcp.env": {
    label: "Environment of an MCP server",
    where: null,
    scoped: true,
    check: stringMap,
  },
  "outlook.oauth": {
    label: "Outlook sign-in (token cache)",
    where: "/inbox login outlook",
    check: tokenCache,
  },
  "gmail.oauth": {
    label: "Gmail sign-in (token cache)",
    where: "/inbox login gmail",
    check: tokenCache,
  },
  "routines.slack_webhook": {
    label: "Slack webhook of a routine",
    where: "/routine slack <id> <webhook url>",
    scoped: true,
    check: prefixed("https://hooks.slack.com/services/", "a Slack incoming webhook"),
  },
  "mobile.device_key": {
    label: "Mobile device E2E key",
    where: "/mobile pair",
    scoped: true,
    check: base64url32,
  },
};

const SHAPE = /^[a-z][a-z0-9_]*\.[a-z0-9_]+(?::[^\s:][^\s]*)?$/;

/** `name` without its `:<scope>`. */
const baseOf = (name: string): string => name.split(":", 1)[0];

/** The names a human may type, for an error: the scoped ones show their scope. */
export const knownNames = (): string[] =>
  Object.entries(KNOWN).map(([n, k]) => (k.scoped ? `${n}:<scope>` : n));

/** One name of `list`; never a value. */
export interface SecretInfo {
  name: string;
  label: string;
  set: boolean;
  updated_at: string | null;
  verified_at: string | null;
  /** the command that sets it, or null: the card does */
  where: string | null;
  /** a value existed but could not be moved here (see `markUnreadable`): it has to be set again */
  needs_reset: boolean;
}

interface Entry {
  value: string;
  updated_at: string;
  verified_at: string | null;
}

/** The file as it is read: the secrets, and the names whose old value could not be read. */
interface Data {
  secrets: Map<string, Entry>;
  unreadable: Map<string, string>;
}

type Listener = (name: string, value: string | null) => void;

/** mtime and size of a file: when either differs from the last read, the file was changed. */
const stamp = (file: string): string | null => {
  try {
    const s = statSync(file, { bigint: true });
    return `${s.mtimeNs}:${s.size}`;
  } catch {
    return null;
  }
};

export class Secrets {
  readonly file: string;
  private data: Data = { secrets: new Map(), unreadable: new Map() };
  /** the stamp of the file `data` was read from; null: there was none */
  private seen: string | null = null;
  /** the values the listeners were last told about */
  private told = new Map<string, string>();
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(file: string) {
    this.file = file;
    this.read();
    this.told = this.values();
  }

  /** The store of the home `dir`. */
  static in(dir: string): Secrets {
    return new Secrets(path.join(dir, SECRETS_FILE));
  }

  private values(): Map<string, string> {
    return new Map([...this.data.secrets].map(([n, e]) => [n, e.value]));
  }

  private read(): void {
    this.seen = stamp(this.file);
    const data: Data = { secrets: new Map(), unreadable: new Map() };
    if (this.seen !== null) {
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(this.file, "utf-8"));
      } catch (e) {
        throw new SecretError(
          `${this.file} is not readable JSON (${(e as Error).message}): fix or remove it`,
        );
      }
      const root = raw as { version?: unknown; secrets?: unknown; unreadable?: unknown } | null;
      if (typeof root !== "object" || root === null || root.version !== 1) {
        throw new SecretError(`${this.file}: expected {"version": 1, "secrets": {…}}`);
      }
      const secrets = (root.secrets ?? {}) as Record<string, Partial<Entry>>;
      for (const [name, e] of Object.entries(secrets)) {
        if (typeof e?.value !== "string") continue;
        data.secrets.set(name, {
          value: e.value,
          updated_at: typeof e.updated_at === "string" ? e.updated_at : "",
          verified_at: typeof e.verified_at === "string" ? e.verified_at : null,
        });
      }
      const unreadable = (root.unreadable ?? {}) as Record<string, unknown>;
      for (const [name, at] of Object.entries(unreadable)) {
        if (typeof at === "string") data.unreadable.set(name, at);
      }
    }
    this.data = data;
  }

  /** Reads the file again when it changed since the last read. */
  private sync(): void {
    if (stamp(this.file) !== this.seen) this.read();
  }

  /** Atomic: written beside the file, then moved over it; a reader never finds half a file. */
  private write(): void {
    const body = {
      version: 1,
      secrets: Object.fromEntries(this.data.secrets),
      ...(this.data.unreadable.size > 0
        ? { unreadable: Object.fromEntries(this.data.unreadable) }
        : {}),
    };
    writeJson(this.file, body, { mode: 0o600 });
    this.seen = stamp(this.file);
  }

  /** Tells the listeners of every name whose value is not what they were last told. */
  private announce(): void {
    const before = this.told;
    const now = this.values();
    this.told = now;
    for (const name of new Set([...before.keys(), ...now.keys()])) {
      const value = now.get(name) ?? null;
      if (value === (before.get(name) ?? null)) continue;
      for (const key of [name, "*"]) {
        for (const cb of [...(this.listeners.get(key) ?? [])]) {
          try {
            cb(name, value);
          } catch (e) {
            // a listener that fails must not stop the write or the listeners after it; its error is not a secret
            console.error(`secrets: a listener of ${name} failed: ${(e as Error).message}`);
          }
        }
      }
    }
  }

  /** What the table says of `name`; a `SecretError` listing the known names when it is none (or its scope does not fit). */
  known(name: string): KnownSecret {
    const base = baseOf(name);
    const known = KNOWN[base];
    if (!SHAPE.test(name) || known === undefined || Boolean(known.scoped) !== name.includes(":")) {
      throw new SecretError(`unknown secret ${name}; known: ${knownNames().join(", ")}`);
    }
    return known;
  }

  /** Whether `name` is kept: for a presence check, which has no need of the value. */
  has(name: string): boolean {
    this.sync();
    return this.data.secrets.has(name);
  }

  /** The value of `name`, or null. Read where it is used, never kept in a field. */
  get(name: string): string | null {
    this.sync();
    return this.data.secrets.get(name)?.value ?? null;
  }

  /**
   * Every kept value by name: the export `Redactor`'s one bulk read (it must see the values to
   * find and number them in text that leaves the machine); never for display, never kept.
   */
  redactable(): Record<string, string> {
    this.sync();
    return Object.fromEntries([...this.data.secrets].map(([name, e]) => [name, e.value]));
  }

  /**
   * Keeps `values` in one write. Another process may have written since the last read: the file
   * is read again first and the merge is written, and the changes of both are told.
   * ponytail: no lock between processes (the server and `luxebots secret`): two writes in the
   * same instant lose one; a lock file if that ever shows.
   */
  setAll(values: Readonly<Record<string, string>>, opts: { verified?: boolean } = {}): void {
    for (const [name, value] of Object.entries(values)) {
      this.known(name);
      if (value === "")
        throw new SecretError(`${name}: an empty value is no secret (drop it instead)`);
    }
    this.sync();
    const at = new Date().toISOString();
    for (const [name, value] of Object.entries(values)) {
      this.data.secrets.set(name, {
        value,
        updated_at: at,
        verified_at: opts.verified ? at : null,
      });
      this.data.unreadable.delete(name);
    }
    this.write();
    this.announce();
  }

  /** Keeps `value` as `name`; `verified`: its provider took it just now. */
  set(name: string, value: string, opts: { verified?: boolean } = {}): void {
    this.setAll({ [name]: value }, opts);
  }

  /** Checks `value` the way the table says (nothing to check: nothing happens); whether its provider took it. */
  async validate(name: string, value: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
    const { check, remote } = this.known(name);
    await check?.(value, fetchFn);
    return check !== undefined && remote === true;
  }

  /** `validate`, then `set`: what a human's `secret set` and the card do. `check: false` keeps it unchecked. */
  async put(
    name: string,
    value: string,
    opts: { check?: boolean; fetchFn?: typeof fetch } = {},
  ): Promise<void> {
    const checked = opts.check === false ? false : await this.validate(name, value, opts.fetchFn);
    this.set(name, value, { verified: checked });
  }

  /** Forgets `name`; whether there was one. */
  drop(name: string): boolean {
    this.sync();
    if (!this.data.secrets.delete(name)) return false;
    this.write();
    this.announce();
    return true;
  }

  /**
   * `name` was kept somewhere older but could not be read there (another user's sealed value):
   * the card says it has to be set again, until it is set.
   */
  markUnreadable(name: string, at = new Date().toISOString()): void {
    this.known(name);
    this.sync();
    this.data.unreadable.set(name, at);
    this.write();
  }

  /** Whether `markUnreadable` named `name` and no `set` has followed. */
  needsReset(name: string): boolean {
    this.sync();
    return this.data.unreadable.has(name);
  }

  /**
   * Moves the value kept as `from` (a name of an older luxebots) to `to`, with its dates; a
   * value already kept as `to` wins and `from` is dropped. Whether `from` was kept.
   */
  rename(from: string, to: string): boolean {
    this.known(to);
    this.sync();
    const e = this.data.secrets.get(from);
    const unreadable = this.data.unreadable.get(from);
    if (e === undefined && unreadable === undefined) return false;
    if (e !== undefined && !this.data.secrets.has(to)) this.data.secrets.set(to, e);
    if (unreadable !== undefined && !this.data.secrets.has(to))
      this.data.unreadable.set(to, unreadable);
    this.data.secrets.delete(from);
    this.data.unreadable.delete(from);
    this.write();
    this.announce();
    return true;
  }

  /** The names that are kept for a known `base` with a scope: `routines.slack_webhook` -> its scopes. */
  scopes(base: string): string[] {
    this.sync();
    return [...this.data.secrets.keys()]
      .filter((n) => baseOf(n) === base && n.includes(":"))
      .map((n) => n.slice(base.length + 1));
  }

  /** Every known name, and every other that is kept; what each is, never its value. */
  list(): SecretInfo[] {
    this.sync();
    const names = new Set<string>();
    for (const [base, k] of Object.entries(KNOWN)) if (!k.scoped) names.add(base);
    for (const n of this.data.secrets.keys()) names.add(n);
    for (const n of this.data.unreadable.keys()) names.add(n);
    return [...names].map((name) => {
      const e = this.data.secrets.get(name);
      const known = KNOWN[baseOf(name)];
      const scope = name.includes(":") ? name.slice(name.indexOf(":")) : "";
      return {
        name,
        label: known ? `${known.label}${scope}` : name,
        set: e !== undefined,
        updated_at: e?.updated_at || null,
        verified_at: e?.verified_at ?? null,
        where: known?.where ?? null,
        needs_reset: this.data.unreadable.has(name),
      };
    });
  }

  /** Looks at the file: re-reads it when it changed and tells the listeners what changed in it. */
  refresh(): void {
    this.sync();
    this.announce();
  }

  /** `cb(name, value)` when `name` (or any name, with `"*"`) is added, changed (value) or dropped (null); answers how to stop. */
  on(name: string, cb: Listener): () => void {
    const set = this.listeners.get(name) ?? new Set<Listener>();
    set.add(cb);
    this.listeners.set(name, set);
    return () => void set.delete(cb);
  }
}
