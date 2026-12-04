/**
 * The git hosts the owner connected, kept in `<home>/git.json` (mode 0600): each one's address,
 * token (sealed, see `std/seal.ts`) and account, whether shipping is on, and how often merges
 * are looked for. A token is checked against its host before it is saved, and nothing here
 * shows it again (`status`): it leaves only as what a push signs in with (`resolve`).
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type GitHost,
  type Hosts,
  PROVIDER_NAMES,
  PROVIDERS,
  type PushAuth,
  parseRemote,
  type RemoteRef,
  realHosts,
  scrubToken,
} from "../integrations/git_host.ts";
import { isFile, readJson, ValueError } from "../std/compat.ts";
import { type Sealer, seal, unseal } from "../std/seal.ts";
import type { GitHostStatus, GitProvider, GitRemoteView, GitStatus } from "./wire.ts";

const MIN_POLL_S = 10;
const MAX_POLL_S = 3600;
const DEFAULT_POLL_S = 30;

interface SavedHost {
  url: string;
  /** the token in the clear; null until `resolve` has unsealed it */
  token: string | null;
  /** base64 of the sealed token, what the file holds; null: a file from before sealing */
  sealed: string | null;
  user: string;
  error: string;
}

interface StoredFile {
  on: boolean;
  poll_interval_s: number;
  hosts: Partial<Record<GitProvider, SavedHost>>;
}

/** A repo's remote on a connected host: the project, its requests, and what a push there needs. */
export interface Resolved {
  readonly ref: RemoteRef;
  readonly host: GitHost;
  /** where the project's git is fetched from and pushed to (`Hosts.gitUrl`) */
  readonly url: string;
  readonly auth: PushAuth;
  /** `text` without the host's token, for anything a human will read */
  scrub(text: string): string;
}

/** What a host kept from before over plain http says: its token never travels unencrypted. */
const HTTP_REFUSED = "http is not allowed: connect again with an https address";

const isHttps = (url: string): boolean => /^https:\/\//i.test(url);

function normalizeUrl(provider: GitProvider, raw?: string): string {
  const value = (raw ?? PROVIDERS[provider].url).trim();
  if (!isHttps(value)) {
    throw new ValueError(`${provider} url must start with https://`);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ValueError(`invalid ${provider} url: ${value}`);
  }
  if (!parsed.hostname) throw new ValueError(`invalid ${provider} url: ${value}`);
  if (parsed.username || parsed.password) {
    throw new ValueError(`${provider} url must not contain embedded credentials`);
  }
  return value.replace(/\/+$/, "");
}

function sameOrigin(a: string, b: string): boolean {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return (
      ua.protocol === ub.protocol &&
      ua.hostname.toLowerCase() === ub.hostname.toLowerCase() &&
      ua.port === ub.port
    );
  } catch {
    return false;
  }
}

export class GitConfig {
  private readonly file: string;
  private readonly hosts: Hosts;
  private data: StoredFile;

  private readonly sealer: Sealer;

  /**
   * `hosts`: where a token's account and a project's requests are reached; default the real
   * hosts over `fetchFn`. `sealer`: what keeps a token in the file; default `std/seal.ts`.
   */
  constructor(file: string, opts: { fetchFn?: typeof fetch; hosts?: Hosts; sealer?: Sealer } = {}) {
    this.file = file;
    this.hosts = opts.hosts ?? realHosts(opts.fetchFn);
    this.sealer = opts.sealer ?? { seal, unseal };
    this.data = this.load();
  }

  private load(): StoredFile {
    if (!isFile(this.file)) {
      return { on: true, poll_interval_s: DEFAULT_POLL_S, hosts: {} };
    }
    const raw = readJson<unknown>(this.file, null);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new ValueError(`${this.file}: expected a JSON object`);
    }
    const obj = raw as Record<string, unknown>;
    const on = typeof obj.on === "boolean" ? obj.on : true;
    const poll =
      typeof obj.poll_interval_s === "number" &&
      Number.isInteger(obj.poll_interval_s) &&
      obj.poll_interval_s >= MIN_POLL_S &&
      obj.poll_interval_s <= MAX_POLL_S
        ? obj.poll_interval_s
        : DEFAULT_POLL_S;
    const hosts: Partial<Record<GitProvider, SavedHost>> = {};
    if (typeof obj.hosts === "object" && obj.hosts !== null && !Array.isArray(obj.hosts)) {
      const h = obj.hosts as Record<string, unknown>;
      for (const provider of PROVIDER_NAMES) {
        const entry = h[provider];
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
        const e = entry as Record<string, unknown>;
        if (typeof e.url !== "string") continue;
        const sealed = typeof e.sealed === "string" && e.sealed !== "" ? e.sealed : null;
        const plain = typeof e.token === "string" && e.token !== "" ? e.token : null;
        if (sealed === null && plain === null) continue;
        hosts[provider] = {
          url: e.url.replace(/\/+$/, ""),
          token: sealed === null ? plain : null,
          sealed,
          user: typeof e.user === "string" ? e.user : "",
          error: typeof e.error === "string" ? e.error : "",
        };
      }
    }
    return { on, poll_interval_s: poll, hosts };
  }

  /**
   * Written beside the file, then moved over it: a reader never finds half a file. A token
   * that is not sealed yet (a file from before sealing) is sealed first; the file is built
   * after that, so the last save always writes the latest data.
   */
  private async save(): Promise<void> {
    for (const saved of Object.values(this.data.hosts)) {
      if (saved.sealed === null && saved.token !== null) {
        saved.sealed = (await this.sealer.seal(Buffer.from(saved.token, "utf-8"))).toString(
          "base64",
        );
      }
    }
    const hosts = Object.fromEntries(
      Object.entries(this.data.hosts).map(([provider, h]) => [
        provider,
        { url: h.url, sealed: h.sealed, user: h.user, error: h.error },
      ]),
    );
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ ...this.data, hosts }, null, 2)}\n`, {
      encoding: "utf-8",
      mode: 0o600,
    });
    renameSync(tmp, this.file);
  }

  /** The connected hosts' addresses: what a remote URL is matched against first. */
  private urls(): Partial<Record<GitProvider, string>> {
    const out: Partial<Record<GitProvider, string>> = {};
    for (const provider of PROVIDER_NAMES) {
      const saved = this.data.hosts[provider];
      if (saved) out[provider] = saved.url;
    }
    return out;
  }

  /** Whether a new feature gets a worktree and a request to merge (`/git on|off`). */
  hostingOn(): boolean {
    return this.data.on;
  }

  async setHostingOn(on: boolean): Promise<void> {
    this.data.on = on;
    await this.save();
  }

  pollIntervalS(): number {
    return this.data.poll_interval_s;
  }

  async setPollIntervalS(seconds: number): Promise<void> {
    if (!Number.isInteger(seconds) || seconds < MIN_POLL_S || seconds > MAX_POLL_S) {
      throw new ValueError(
        `poll interval must be an integer between ${MIN_POLL_S} and ${MAX_POLL_S} seconds`,
      );
    }
    this.data.poll_interval_s = seconds;
    await this.save();
  }

  /** Keep `token` for the host at `url` (default: the public one), once the host says whose it is. */
  async connect(
    provider: GitProvider,
    token: string,
    url?: string,
  ): Promise<{ user: string; url: string }> {
    const cleanToken = token.trim();
    if (!cleanToken || /\s/.test(cleanToken)) {
      throw new ValueError("token must be a non-empty string without whitespace");
    }
    const cleanUrl = normalizeUrl(provider, url);
    const user = await this.hosts.account(provider, cleanUrl, cleanToken);
    this.data.hosts[provider] = { url: cleanUrl, token: cleanToken, sealed: null, user, error: "" };
    await this.save();
    return { user, url: cleanUrl };
  }

  async disconnect(provider: GitProvider): Promise<boolean> {
    if (!this.data.hosts[provider]) return false;
    delete this.data.hosts[provider];
    await this.save();
    return true;
  }

  /** The host's last failure, for its card (`""`: it works). */
  async setError(provider: GitProvider, error: string): Promise<void> {
    const cur = this.data.hosts[provider];
    if (!cur || cur.error === error) return;
    cur.error = error;
    await this.save();
  }

  /**
   * `remoteUrl` as a project of a connected host; null when it is none, or its host is not
   * connected, or its token cannot be unsealed (the host's card says so).
   */
  async resolve(remoteUrl: string): Promise<Resolved | null> {
    const ref = parseRemote(remoteUrl, this.urls());
    if (!ref) return null;
    const saved = this.data.hosts[ref.provider];
    if (!saved || !isHttps(saved.url)) return null;
    if (!sameOrigin(saved.url, ref.baseUrl)) return null;
    if (saved.token === null) {
      try {
        saved.token = (
          await this.sealer.unseal(Buffer.from(saved.sealed ?? "", "base64"))
        ).toString("utf-8");
      } catch {
        saved.error = "the saved token cannot be read: connect again";
        return null;
      }
    }
    const { token } = saved;
    return {
      ref,
      host: this.hosts.host(ref, token),
      url: this.hosts.gitUrl(ref),
      auth: { provider: ref.provider, baseUrl: ref.baseUrl, token },
      scrub: (text) => scrubToken(text, token),
    };
  }

  /** What `GET /api/git` and `/git` show: every host in order, the repo's remote and whether its bot is on; no token. */
  status(remoteUrl?: string | null, bot = false): GitStatus {
    const parsed = remoteUrl ? parseRemote(remoteUrl, this.urls()) : null;
    const remote: GitRemoteView | null = parsed
      ? {
          provider: parsed.provider,
          base_url: parsed.baseUrl,
          project_path: parsed.projectPath,
        }
      : null;
    const hosts: GitHostStatus[] = PROVIDER_NAMES.map((provider) => {
      const saved = this.data.hosts[provider];
      return {
        provider,
        url: saved?.url ?? PROVIDERS[provider].url,
        connected: saved !== undefined,
        user: saved?.user ?? "",
        error: saved && !isHttps(saved.url) ? HTTP_REFUSED : (saved?.error ?? ""),
      };
    });
    return {
      on: this.data.on,
      poll_interval_s: this.data.poll_interval_s,
      bot,
      remote,
      hosts,
    };
  }
}
