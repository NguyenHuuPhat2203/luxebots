import path from "node:path";
import {
  type ConnectedHosts,
  type GitHost,
  PROVIDER_NAMES,
  type PushAuth,
  type RemoteRef,
  scrubToken,
} from "../integrations/git_contract.ts";
import { PROVIDERS, parseRemote, realHosts } from "../integrations/git_host.ts";
import { InvalidValueError } from "../std/errors.ts";
import { isFile, readJson, writeJson } from "../std/files.ts";
import { isRecord } from "../std/values.ts";
import { Secrets } from "./secrets.ts";
import type { GitHostStatus, GitProvider, GitRemoteView, GitStatus } from "./wire.ts";

const MIN_POLL_S: number = 10;
const MAX_POLL_S: number = 3600;
const DEFAULT_POLL_S: number = 30;

interface SavedHost {
  url: string;
  user: string;
  error: string;
}

type SavedHosts = Partial<Record<GitProvider, SavedHost>>;

interface StoredFile {
  on: boolean;
  pollIntervalS: number;
  hosts: SavedHosts;
}

export interface Resolved {
  readonly ref: RemoteRef;
  readonly host: GitHost;
  readonly url: string;
  readonly auth: PushAuth;
  scrub(text: string): string;
}

interface GitConfigOptions {
  readonly fetchFn?: typeof fetch;
  readonly hosts?: ConnectedHosts;
  readonly secrets?: Secrets;
}

const HTTP_REFUSED: string = "http is not allowed: connect again with an https address";

const NO_TOKEN: string = "no token is kept for it: connect again";

const UNREADABLE: string = "the saved token cannot be read: connect again";

const isHttps = (url: string): boolean => /^https:\/\//i.test(url);

function normalizeUrl(provider: GitProvider, raw?: string): string {
  const value = (raw ?? PROVIDERS[provider].url).trim();
  if (!isHttps(value)) {
    throw new InvalidValueError(`${provider} url must start with https://`);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new InvalidValueError(`invalid ${provider} url: ${value}`);
  }
  if (!parsed.hostname) throw new InvalidValueError(`invalid ${provider} url: ${value}`);
  if (parsed.username || parsed.password) {
    throw new InvalidValueError(`${provider} url must not contain embedded credentials`);
  }
  return value.replace(/\/+$/, "");
}

function sameOrigin(saved: string, remote: string): boolean {
  try {
    const savedUrl = new URL(saved);
    const remoteUrl = new URL(remote);
    return (
      savedUrl.protocol === remoteUrl.protocol &&
      savedUrl.hostname.toLowerCase() === remoteUrl.hostname.toLowerCase() &&
      savedUrl.port === remoteUrl.port
    );
  } catch {
    return false;
  }
}

function parsePollInterval(value: unknown): number {
  const isValid =
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_POLL_S &&
    value <= MAX_POLL_S;
  return isValid ? value : DEFAULT_POLL_S;
}

function parseHost(entry: unknown): SavedHost | null {
  if (!isRecord(entry) || typeof entry.url !== "string") return null;
  return {
    url: entry.url.replace(/\/+$/, ""),
    user: typeof entry.user === "string" ? entry.user : "",
    error: typeof entry.error === "string" ? entry.error : "",
  };
}

function parseHosts(value: unknown): SavedHosts {
  const hosts: SavedHosts = {};
  if (!isRecord(value)) return hosts;
  for (const provider of PROVIDER_NAMES) {
    const host = parseHost(value[provider]);
    if (host !== null) hosts[provider] = host;
  }
  return hosts;
}

function loadStored(file: string): StoredFile {
  if (!isFile(file)) return { on: true, pollIntervalS: DEFAULT_POLL_S, hosts: {} };
  const contents = readJson<unknown>(file, null);
  if (!isRecord(contents)) {
    throw new InvalidValueError(`${file}: expected a JSON object`);
  }
  return {
    on: typeof contents.on === "boolean" ? contents.on : true,
    pollIntervalS: parsePollInterval(contents.pollIntervalS),
    hosts: parseHosts(contents.hosts),
  };
}

export interface GitStatusQuery {
  readonly remoteUrl?: string | null;
  readonly botOn?: boolean;
}

export class GitConfig {
  private readonly file: string;
  private readonly hosts: ConnectedHosts;
  private readonly data: StoredFile;
  private readonly secrets: Secrets;

  constructor(file: string, options: GitConfigOptions = {}) {
    this.file = file;
    this.hosts = options.hosts ?? realHosts(options.fetchFn);
    this.secrets = options.secrets ?? Secrets.inHome(path.dirname(file));
    this.data = loadStored(file);
  }

  hostingOn(): boolean {
    return this.data.on;
  }

  setHostingOn(enabled: boolean): void {
    this.data.on = enabled;
    this.save();
  }

  pollIntervalS(): number {
    return this.data.pollIntervalS;
  }

  setPollIntervalS(seconds: number): void {
    if (!Number.isInteger(seconds) || seconds < MIN_POLL_S || seconds > MAX_POLL_S) {
      throw new InvalidValueError(
        `poll interval must be an integer between ${MIN_POLL_S} and ${MAX_POLL_S} seconds`,
      );
    }
    this.data.pollIntervalS = seconds;
    this.save();
  }

  async connect(
    provider: GitProvider,
    token: string,
    url?: string,
  ): Promise<{ user: string; url: string }> {
    const cleanToken = token.trim();
    if (!cleanToken || /\s/.test(cleanToken)) {
      throw new InvalidValueError("token must be a non-empty string without whitespace");
    }
    const cleanUrl = normalizeUrl(provider, url);
    const user = await this.hosts.account(provider, cleanUrl, cleanToken);
    this.secrets.set(`${provider}.token`, cleanToken, { verified: true });
    this.data.hosts[provider] = { url: cleanUrl, user, error: "" };
    this.save();
    return { user, url: cleanUrl };
  }

  disconnect(provider: GitProvider): boolean {
    const hadToken = this.secrets.drop(`${provider}.token`);
    if (!this.data.hosts[provider]) return hadToken;
    delete this.data.hosts[provider];
    this.save();
    return true;
  }

  setError(provider: GitProvider, error: string): void {
    const saved = this.data.hosts[provider];
    if (!saved || saved.error === error) return;
    saved.error = error;
    this.save();
  }

  resolve(remoteUrl: string): Resolved | null {
    const ref = parseRemote(remoteUrl, this.urls());
    if (!ref) return null;
    const saved = this.data.hosts[ref.provider];
    if (!saved || !isHttps(saved.url)) return null;
    if (!sameOrigin(saved.url, ref.baseUrl)) return null;
    const token = this.tokenOf(ref.provider);
    if (token === null) return null;
    return {
      ref,
      host: this.hosts.host(ref, token),
      url: this.hosts.gitUrl(ref),
      auth: { provider: ref.provider, baseUrl: ref.baseUrl, token },
      scrub: (text: string): string => scrubToken(text, token),
    };
  }

  status({ remoteUrl, botOn = false }: GitStatusQuery = {}): GitStatus {
    return {
      on: this.data.on,
      pollIntervalS: this.data.pollIntervalS,
      bot: botOn,
      remote: this.remoteView(remoteUrl),
      hosts: PROVIDER_NAMES.map((provider) => this.hostStatus(provider)),
    };
  }

  private remoteView(remoteUrl: string | null | undefined): GitRemoteView | null {
    const parsed = remoteUrl ? parseRemote(remoteUrl, this.urls()) : null;
    if (!parsed) return null;
    const { provider, baseUrl, projectPath } = parsed;
    return { provider, baseUrl, projectPath };
  }

  private hostStatus(provider: GitProvider): GitHostStatus {
    const saved = this.data.hosts[provider];
    const hasToken = this.secrets.has(`${provider}.token`);
    return {
      provider,
      url: saved?.url ?? PROVIDERS[provider].url,
      connected: saved !== undefined && hasToken,
      user: saved?.user ?? "",
      error: saved ? this.hostError(provider, saved, hasToken) : "",
    };
  }

  private hostError(provider: GitProvider, saved: SavedHost, hasToken: boolean): string {
    if (!isHttps(saved.url)) return HTTP_REFUSED;
    if (hasToken) return saved.error;
    return this.secrets.needsReset(`${provider}.token`) ? UNREADABLE : NO_TOKEN;
  }

  private save(): void {
    writeJson(this.file, this.data, { mode: 0o600 });
  }

  private tokenOf(provider: GitProvider): string | null {
    return this.secrets.get(`${provider}.token`);
  }

  private urls(): Partial<Record<GitProvider, string>> {
    const urls: Partial<Record<GitProvider, string>> = {};
    for (const provider of PROVIDER_NAMES) {
      const saved = this.data.hosts[provider];
      if (saved && this.tokenOf(provider) !== null) urls[provider] = saved.url;
    }
    return urls;
  }
}
