/**
 * Git hosting adapters (Strategy) for opening and polling Merge Requests / Pull Requests:
 * GitLab (priority, gitlab.com and self-hosted) and GitHub (github.com and Enterprise),
 * plus FakeGitHost for offline tests and parseRemote for SSH/HTTPS remote URLs.
 */
import type { FeaturePR, GitProvider, PRState } from "../core/wire.ts";
import { errorText } from "../std/compat.ts";

const HTTP_TIMEOUT_MS = 20_000;

export interface RemoteRef {
  readonly provider: GitProvider;
  readonly baseUrl: string;
  readonly projectPath: string;
}

export interface CreatePRInput {
  readonly branch: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
  readonly draft?: boolean;
  readonly labels?: readonly string[];
}

export type PR = FeaturePR;

/** An error talking to a GitLab/GitHub API. `transient`: safe to retry with backoff. */
export class GitHostError extends Error {
  override name = "GitHostError";
  readonly status: number | null;
  readonly transient: boolean;

  constructor(message: string, status: number | null = null, transient?: boolean) {
    super(message);
    this.status = status;
    this.transient = transient ?? (status === null || status === 429 || status >= 500);
  }
}

export interface GitHost {
  readonly provider: GitProvider;
  verify(): Promise<{ user: string }>;
  findOpenPR(branch: string, base: string): Promise<PR | null>;
  createPR(input: CreatePRInput): Promise<PR>;
  getPR(number: number): Promise<PR>;
}

/** Remove any occurrence of `token` (raw, URL-encoded, or Basic-auth encoded) from `text`. */
export function scrubToken(text: string, token: string): string {
  if (!token) return text;
  let out = text.replaceAll(token, "[redacted]");
  const encoded = encodeURIComponent(token);
  if (encoded !== token) out = out.replaceAll(encoded, "[redacted]");
  for (const user of ["oauth2", "x-access-token"]) {
    const basic = Buffer.from(`${user}:${token}`, "utf-8").toString("base64");
    out = out.replaceAll(basic, "[redacted]");
  }
  return out;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function cleanProjectPath(raw: string): string | null {
  const cleaned = raw
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
  const parts = cleaned.split("/").filter((p) => p !== "");
  if (parts.length < 2 || parts.some((p) => p === "." || p === "..")) return null;
  return parts.join("/");
}

interface ParsedUrl {
  hostname: string;
  port: string;
  origin: string | null;
  projectPath: string;
}

function splitRemoteUrl(remoteUrl: string): ParsedUrl | null {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return null;

  // SCP-like SSH syntax: git@gitlab.com:team/sub/repo.git
  const scp = /^(?:[^@\s/]+@)?([^:/\s]+):(.+)$/.exec(trimmed);
  if (scp && !trimmed.includes("://")) {
    const hostname = scp[1].toLowerCase();
    const projectPath = cleanProjectPath(scp[2]);
    if (!projectPath) return null;
    return { hostname, port: "", origin: null, projectPath };
  }

  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  const hostname = u.hostname.toLowerCase();
  if (!hostname) return null;
  const projectPath = cleanProjectPath(u.pathname);
  if (!projectPath) return null;
  const isHttp = u.protocol === "http:" || u.protocol === "https:";
  const origin = isHttp ? `${u.protocol}//${u.host.toLowerCase()}` : null;
  return { hostname, port: isHttp ? u.port : "", origin, projectPath };
}

/**
 * Parse a git remote URL (SSH or HTTPS) into `{ provider, baseUrl, projectPath }`.
 * Matches configured self-hosted URLs first (so internal hostnames without "gitlab" still match).
 */
export function parseRemote(
  remoteUrl: string,
  configured?: Partial<Record<GitProvider, string>>,
): RemoteRef | null {
  const parsed = splitRemoteUrl(remoteUrl);
  if (!parsed) return null;

  if (configured) {
    for (const provider of ["gitlab", "github"] as const) {
      const raw = configured[provider];
      if (!raw) continue;
      let u: URL;
      try {
        u = new URL(raw);
      } catch {
        continue;
      }
      if (u.hostname.toLowerCase() !== parsed.hostname) continue;
      // For HTTP/HTTPS remotes, also require matching port so tokens never cross origins/ports.
      if (parsed.origin !== null && u.port !== parsed.port) continue;
      const baseUrl = stripTrailingSlash(raw);
      return { provider, baseUrl, projectPath: parsed.projectPath };
    }
  }

  if (parsed.hostname === "github.com") {
    return {
      provider: "github",
      baseUrl: "https://github.com",
      projectPath: parsed.projectPath,
    };
  }
  if (parsed.hostname === "gitlab.com" || parsed.hostname.includes("gitlab")) {
    return {
      provider: "gitlab",
      baseUrl: parsed.origin ?? `https://${parsed.hostname}`,
      projectPath: parsed.projectPath,
    };
  }
  return null;
}

type JsonObj = Record<string, unknown>;

function asObj(v: unknown, label: string): JsonObj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new GitHostError(`unexpected ${label} response`, null, false);
  }
  return v as JsonObj;
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function safeHttpUrl(v: unknown): string {
  const s = typeof v === "string" ? v.trim() : "";
  return /^https?:\/\//i.test(s) ? s : "";
}

function nestedStr(obj: unknown, key: string): string | null {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return null;
  return strOrNull((obj as JsonObj)[key]);
}

/** GitLab REST API v4 adapter (gitlab.com and self-hosted, including nested subgroups). */
export class GitLabHost implements GitHost {
  readonly provider: GitProvider = "gitlab";
  private readonly baseUrl: string;
  private readonly projectPath: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;

  constructor(baseUrl: string, projectPath: string, token: string, fetchFn: typeof fetch = fetch) {
    this.baseUrl = stripTrailingSlash(baseUrl);
    this.projectPath = projectPath;
    this.token = token;
    this.fetchFn = fetchFn;
  }

  private projectId(): string {
    return encodeURIComponent(this.projectPath);
  }

  private async request(pathname: string, init: RequestInit = {}): Promise<unknown> {
    const url = `${this.baseUrl}/api/v4${pathname}`;
    const headers = new Headers(init.headers);
    headers.set("PRIVATE-TOKEN", this.token);
    headers.set("Accept", "application/json");
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        ...init,
        headers,
        signal: init.signal ?? AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
    } catch (e) {
      throw new GitHostError(
        `GitLab request failed: ${scrubToken(errorText(e), this.token)}`,
        null,
        true,
      );
    }
    if (!res.ok) {
      let body = "";
      try {
        body = scrubToken((await res.text()).trim().slice(0, 300), this.token);
      } catch {
        // ignore unreadable error body
      }
      throw new GitHostError(`GitLab HTTP ${res.status}${body ? `: ${body}` : ""}`, res.status);
    }
    try {
      return await res.json();
    } catch (e) {
      throw new GitHostError(
        `GitLab invalid JSON: ${scrubToken(errorText(e), this.token)}`,
        res.status,
        false,
      );
    }
  }

  private mapMR(raw: unknown): PR {
    const d = asObj(raw, "GitLab MR");
    const rawState = String(d.state ?? "opened");
    const state: PRState =
      rawState === "merged" ? "merged" : rawState === "closed" ? "closed" : "open";
    const mergedBy = nestedStr(d.merged_by, "username") ?? nestedStr(d.merge_user, "username");
    return {
      provider: "gitlab",
      number: Number(d.iid),
      url: safeHttpUrl(d.web_url),
      state,
      branch: String(d.source_branch ?? ""),
      base: String(d.target_branch ?? ""),
      merged_by: mergedBy,
      merged_at: strOrNull(d.merged_at),
      merge_commit: strOrNull(d.merge_commit_sha),
    };
  }

  async verify(): Promise<{ user: string }> {
    const d = asObj(await this.request("/user"), "GitLab user");
    const user = strOrNull(d.username);
    if (!user) throw new GitHostError("GitLab did not return a username", null, false);
    return { user };
  }

  async findOpenPR(branch: string, base: string): Promise<PR | null> {
    const qs = new URLSearchParams({
      state: "opened",
      source_branch: branch,
      target_branch: base,
    });
    const data = await this.request(
      `/projects/${this.projectId()}/merge_requests?${qs.toString()}`,
    );
    if (!Array.isArray(data) || data.length === 0) return null;
    return this.mapMR(data[0]);
  }

  async createPR(input: CreatePRInput): Promise<PR> {
    const title =
      input.draft && !/^draft:/i.test(input.title) ? `Draft: ${input.title}` : input.title;
    const payload: Record<string, unknown> = {
      source_branch: input.branch,
      target_branch: input.base,
      title,
      description: input.body,
      remove_source_branch: true,
    };
    if (input.labels && input.labels.length > 0) {
      payload.labels = input.labels.join(",");
    }
    const data = await this.request(`/projects/${this.projectId()}/merge_requests`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return this.mapMR(data);
  }

  async getPR(number: number): Promise<PR> {
    const data = await this.request(`/projects/${this.projectId()}/merge_requests/${number}`);
    return this.mapMR(data);
  }
}

/** GitHub REST API v3 adapter (github.com and GitHub Enterprise). */
export class GitHubHost implements GitHost {
  readonly provider: GitProvider = "github";
  private readonly apiBase: string;
  private readonly projectPath: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;

  constructor(baseUrl: string, projectPath: string, token: string, fetchFn: typeof fetch = fetch) {
    const cleanBase = stripTrailingSlash(baseUrl);
    let isCloud = false;
    try {
      isCloud = new URL(cleanBase).hostname.toLowerCase() === "github.com";
    } catch {
      isCloud = false;
    }
    this.apiBase = isCloud ? "https://api.github.com" : `${cleanBase}/api/v3`;
    this.projectPath = projectPath
      .split("/")
      .map((s) => encodeURIComponent(s))
      .join("/");
    this.token = token;
    this.fetchFn = fetchFn;
  }

  private async request(pathname: string, init: RequestInit = {}): Promise<unknown> {
    const url = `${this.apiBase}${pathname}`;
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${this.token}`);
    headers.set("Accept", "application/vnd.github+json");
    headers.set("X-GitHub-Api-Version", "2022-11-28");
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        ...init,
        headers,
        signal: init.signal ?? AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
    } catch (e) {
      throw new GitHostError(
        `GitHub request failed: ${scrubToken(errorText(e), this.token)}`,
        null,
        true,
      );
    }
    if (!res.ok) {
      let body = "";
      try {
        body = scrubToken((await res.text()).trim().slice(0, 300), this.token);
      } catch {
        // ignore unreadable error body
      }
      throw new GitHostError(`GitHub HTTP ${res.status}${body ? `: ${body}` : ""}`, res.status);
    }
    try {
      return await res.json();
    } catch (e) {
      throw new GitHostError(
        `GitHub invalid JSON: ${scrubToken(errorText(e), this.token)}`,
        res.status,
        false,
      );
    }
  }

  private mapPR(raw: unknown): PR {
    const d = asObj(raw, "GitHub PR");
    const merged = d.merged === true || strOrNull(d.merged_at) !== null;
    const state: PRState = merged ? "merged" : d.state === "closed" ? "closed" : "open";
    return {
      provider: "github",
      number: Number(d.number),
      url: safeHttpUrl(d.html_url),
      state,
      branch: nestedStr(d.head, "ref") ?? "",
      base: nestedStr(d.base, "ref") ?? "",
      merged_by: nestedStr(d.merged_by, "login"),
      merged_at: strOrNull(d.merged_at),
      merge_commit: strOrNull(d.merge_commit_sha),
    };
  }

  async verify(): Promise<{ user: string }> {
    const d = asObj(await this.request("/user"), "GitHub user");
    const user = strOrNull(d.login);
    if (!user) throw new GitHostError("GitHub did not return a login", null, false);
    return { user };
  }

  async findOpenPR(branch: string, base: string): Promise<PR | null> {
    const owner = this.projectPath.split("/")[0] ?? "";
    const qs = new URLSearchParams({
      state: "open",
      head: `${owner}:${branch}`,
      base,
    });
    const data = await this.request(`/repos/${this.projectPath}/pulls?${qs.toString()}`);
    if (!Array.isArray(data) || data.length === 0) return null;
    return this.mapPR(data[0]);
  }

  async createPR(input: CreatePRInput): Promise<PR> {
    const data = await this.request(`/repos/${this.projectPath}/pulls`, {
      method: "POST",
      body: JSON.stringify({
        title: input.title,
        head: input.branch,
        base: input.base,
        body: input.body,
        draft: input.draft ?? false,
      }),
    });
    const pr = this.mapPR(data);
    if (input.labels && input.labels.length > 0) {
      try {
        await this.request(`/repos/${this.projectPath}/issues/${pr.number}/labels`, {
          method: "POST",
          body: JSON.stringify({ labels: [...input.labels] }),
        });
      } catch {
        // Best-effort: the PR is already created on GitHub, so label permission errors must not fail shipping.
      }
    }
    return pr;
  }

  async getPR(number: number): Promise<PR> {
    const data = await this.request(`/repos/${this.projectPath}/pulls/${number}`);
    return this.mapPR(data);
  }
}

/** In-memory GitHost for offline unit and orchestrator tests. */
export class FakeGitHost implements GitHost {
  readonly provider: GitProvider;
  private readonly baseUrl: string;
  private readonly projectPath: string;
  private readonly user: string;
  private nextNum = 1;
  private readonly prs = new Map<number, PR>();
  private readonly failures: Error[] = [];
  createCalls = 0;

  constructor(
    provider: GitProvider = "gitlab",
    opts: { baseUrl?: string; projectPath?: string; user?: string } = {},
  ) {
    this.provider = provider;
    this.baseUrl = stripTrailingSlash(
      opts.baseUrl ?? (provider === "gitlab" ? "https://gitlab.com" : "https://github.com"),
    );
    this.projectPath = opts.projectPath ?? "acme/app";
    this.user = opts.user ?? "tester";
  }

  failNext(err: Error): void {
    this.failures.push(err);
  }

  private maybeFail(): void {
    const err = this.failures.shift();
    if (err) throw err;
  }

  async verify(): Promise<{ user: string }> {
    this.maybeFail();
    return { user: this.user };
  }

  async findOpenPR(branch: string, base: string): Promise<PR | null> {
    this.maybeFail();
    for (const pr of this.prs.values()) {
      if (pr.state === "open" && pr.branch === branch && pr.base === base) return { ...pr };
    }
    return null;
  }

  async createPR(input: CreatePRInput): Promise<PR> {
    this.maybeFail();
    this.createCalls++;
    const num = this.nextNum++;
    const seg = this.provider === "gitlab" ? "-/merge_requests" : "pull";
    const pr: PR = {
      provider: this.provider,
      number: num,
      url: `${this.baseUrl}/${this.projectPath}/${seg}/${num}`,
      state: "open",
      branch: input.branch,
      base: input.base,
      merged_by: null,
      merged_at: null,
      merge_commit: null,
    };
    this.prs.set(num, pr);
    return { ...pr };
  }

  async getPR(number: number): Promise<PR> {
    this.maybeFail();
    const pr = this.prs.get(number);
    if (!pr) throw new GitHostError(`PR #${number} not found`, 404, false);
    return { ...pr };
  }

  markMerged(
    number: number,
    mergedBy = "owner",
    mergeCommit = "deadbeef",
    mergedAt = "2026-12-03T12:00:00Z",
  ): void {
    const pr = this.prs.get(number);
    if (!pr) throw new Error(`no PR ${number}`);
    this.prs.set(number, {
      ...pr,
      state: "merged",
      merged_by: mergedBy,
      merged_at: mergedAt,
      merge_commit: mergeCommit,
    });
  }

  markClosed(number: number): void {
    const pr = this.prs.get(number);
    if (!pr) throw new Error(`no PR ${number}`);
    this.prs.set(number, { ...pr, state: "closed" });
  }
}
