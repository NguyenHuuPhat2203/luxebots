/**
 * Persistent Git hosting configuration stored at `<home>/git.json` (`0o600`):
 * connected GitLab/GitHub host URLs + personal access tokens (verified before save),
 * global on/off toggle, polling interval, remote resolution, and redacted status view.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type GitHost,
  GitHubHost,
  GitLabHost,
  parseRemote,
  type RemoteRef,
} from "../integrations/git_host.ts";
import { isFile, readJson, ValueError } from "../std/compat.ts";
import type { GitHostStatus, GitProvider, GitRemoteView, GitStatus } from "./wire.ts";

const DEFAULT_URLS: Record<GitProvider, string> = {
  gitlab: "https://gitlab.com",
  github: "https://github.com",
};
const PROVIDERS: readonly GitProvider[] = ["gitlab", "github"];
const MIN_POLL_S = 10;
const MAX_POLL_S = 3600;
const DEFAULT_POLL_S = 30;

export interface SavedHost {
  readonly url: string;
  readonly token: string;
  readonly user: string;
  readonly error: string;
}

interface StoredFile {
  on: boolean;
  poll_interval_s: number;
  hosts: Partial<Record<GitProvider, SavedHost>>;
}

function normalizeUrl(provider: GitProvider, raw?: string): string {
  const value = (raw ?? DEFAULT_URLS[provider]).trim();
  if (!/^https?:\/\//i.test(value)) {
    throw new ValueError(`${provider} url must start with http:// or https://`);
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
  private readonly fetchFn: typeof fetch;
  private readonly hostFactory?: (ref: RemoteRef, token: string) => GitHost;
  private data: StoredFile;

  constructor(
    file: string,
    opts: {
      fetchFn?: typeof fetch;
      hostFactory?: (ref: RemoteRef, token: string) => GitHost;
    } = {},
  ) {
    this.file = file;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.hostFactory = opts.hostFactory;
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
      for (const provider of PROVIDERS) {
        const entry = h[provider];
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
        const e = entry as Record<string, unknown>;
        if (typeof e.token === "string" && e.token !== "" && typeof e.url === "string") {
          hosts[provider] = {
            url: e.url.replace(/\/+$/, ""),
            token: e.token,
            user: typeof e.user === "string" ? e.user : "",
            error: typeof e.error === "string" ? e.error : "",
          };
        }
      }
    }
    return { on, poll_interval_s: poll, hosts };
  }

  private save(): void {
    const dir = path.dirname(this.file);
    mkdirSync(dir, { recursive: true });
    const tmp = `${this.file}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, {
      encoding: "utf-8",
      mode: 0o600,
    });
    if (process.platform !== "win32") {
      try {
        chmodSync(tmp, 0o600);
      } catch {
        // ignore chmod failures on mounted filesystems
      }
    }
    renameSync(tmp, this.file);
  }

  private makeHost(ref: RemoteRef, token: string): GitHost {
    if (this.hostFactory) return this.hostFactory(ref, token);
    return ref.provider === "gitlab"
      ? new GitLabHost(ref.baseUrl, ref.projectPath, token, this.fetchFn)
      : new GitHubHost(ref.baseUrl, ref.projectPath, token, this.fetchFn);
  }

  on(): boolean {
    return this.data.on;
  }

  setOn(on: boolean): void {
    this.data.on = on;
    this.save();
  }

  pollIntervalS(): number {
    return this.data.poll_interval_s;
  }

  setPollIntervalS(seconds: number): void {
    if (!Number.isInteger(seconds) || seconds < MIN_POLL_S || seconds > MAX_POLL_S) {
      throw new ValueError(
        `poll interval must be an integer between ${MIN_POLL_S} and ${MAX_POLL_S} seconds`,
      );
    }
    this.data.poll_interval_s = seconds;
    this.save();
  }

  configuredUrls(): Partial<Record<GitProvider, string>> {
    const out: Partial<Record<GitProvider, string>> = {};
    for (const provider of PROVIDERS) {
      const saved = this.data.hosts[provider];
      if (saved) out[provider] = saved.url;
    }
    return out;
  }

  get(provider: GitProvider): SavedHost | null {
    return this.data.hosts[provider] ?? null;
  }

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
    const ref: RemoteRef = { provider, baseUrl: cleanUrl, projectPath: "_/_" };
    const host = this.makeHost(ref, cleanToken);
    const { user } = await host.verify();
    this.data.hosts[provider] = {
      url: cleanUrl,
      token: cleanToken,
      user,
      error: "",
    };
    this.save();
    return { user, url: cleanUrl };
  }

  disconnect(provider: GitProvider): boolean {
    if (!this.data.hosts[provider]) return false;
    delete this.data.hosts[provider];
    this.save();
    return true;
  }

  setError(provider: GitProvider, error: string): void {
    const cur = this.data.hosts[provider];
    if (!cur || cur.error === error) return;
    this.data.hosts[provider] = { ...cur, error };
    this.save();
  }

  /** Match `remoteUrl` to a connected Git host. Returns null if unrecognized or not connected. */
  resolve(remoteUrl: string): { ref: RemoteRef; host: GitHost; token: string } | null {
    const ref = parseRemote(remoteUrl, this.configuredUrls());
    if (!ref) return null;
    const saved = this.data.hosts[ref.provider];
    if (!saved) return null;
    if (!sameOrigin(saved.url, ref.baseUrl)) return null;
    return { ref, host: this.makeHost(ref, saved.token), token: saved.token };
  }

  /** Redacted view for GET /api/git (ordered gitlab, github; never includes tokens). */
  status(remoteUrl?: string | null): GitStatus {
    const parsed = remoteUrl ? parseRemote(remoteUrl, this.configuredUrls()) : null;
    const remote: GitRemoteView | null = parsed
      ? {
          provider: parsed.provider,
          base_url: parsed.baseUrl,
          project_path: parsed.projectPath,
        }
      : null;
    const hosts: GitHostStatus[] = PROVIDERS.map((provider) => {
      const saved = this.data.hosts[provider];
      return {
        provider,
        url: saved?.url ?? DEFAULT_URLS[provider],
        connected: saved !== undefined,
        user: saved?.user ?? "",
        error: saved?.error ?? "",
      };
    });
    return {
      on: this.data.on,
      poll_interval_s: this.data.poll_interval_s,
      remote,
      hosts,
    };
  }
}
