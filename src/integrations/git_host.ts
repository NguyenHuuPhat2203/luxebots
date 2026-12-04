/**
 * GitLab and GitHub as the place a pushed branch becomes a request to merge: what differs
 * between the two (`PROVIDERS`), a remote URL read as a project of one of them (`parseRemote`),
 * the account behind a token and the requests of one project (`Hosts`, `GitHost`; `FakeGitHost`
 * for tests). No token leaves in an error (`scrubToken`).
 */
import type { FeaturePR, GitProvider, PRState } from "../core/wire.ts";
import { errorText } from "../std/compat.ts";

const HTTP_TIMEOUT_MS = 20_000;

/** A project on a host, as its remote URL names it. */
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

/** What a push over HTTPS signs in with: a host's token, for that host's address only. */
export interface PushAuth {
  readonly provider: GitProvider;
  readonly baseUrl: string;
  readonly token: string;
}

/** A host's API refused or made no sense. `status`: its HTTP status, null when there was none to read. */
export class GitHostError extends Error {
  override name = "GitHostError";
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }

  /** Whether another try may pass: the host was busy or broken (429, 5xx). */
  get transient(): boolean {
    return this.status === 429 || (this.status !== null && this.status >= 500);
  }
}

/** The host did not answer at all (no network, the time limit): another try may pass. */
export class HostDown extends GitHostError {
  override name = "HostDown";

  override get transient(): boolean {
    return true;
  }
}

/** The requests to merge of one project on one host. */
export interface GitHost {
  readonly provider: GitProvider;
  findOpenPR(branch: string, base: string): Promise<FeaturePR | null>;
  createPR(input: CreatePRInput): Promise<FeaturePR>;
  getPR(number: number): Promise<FeaturePR>;
}

/** Where the harness reaches the hosts: the real ones (`realHosts`), or a test's. */
export interface Hosts {
  /** The user name of the account `token` belongs to on the host at `baseUrl`. */
  account(provider: GitProvider, baseUrl: string, token: string): Promise<string>;
  host(ref: RemoteRef, token: string): GitHost;
  /** Where the project's git is fetched from and pushed to. */
  gitUrl(ref: RemoteRef): string;
}

/** What differs between the hosts, in one place: a third host is one more entry. */
interface Provider {
  /** the public host's address */
  readonly url: string;
  /** the user name a token pushes as over HTTPS */
  readonly pushUser: string;
  /** what the host calls a request to merge, the mark it writes before its number, its page under the project's */
  readonly request: string;
  readonly mark: string;
  readonly page: string;
  account(baseUrl: string, token: string, fetchFn: typeof fetch): Promise<string>;
  host(ref: RemoteRef, token: string, fetchFn: typeof fetch): GitHost;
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
 * A git remote URL (SSH or HTTPS) as a project of a host, or null when it is none we know.
 * `configured`: the addresses of the connected hosts, tried first, so a self-hosted one
 * whose name says nothing still matches.
 */
export function parseRemote(
  remoteUrl: string,
  configured?: Partial<Record<GitProvider, string>>,
): RemoteRef | null {
  const parsed = splitRemoteUrl(remoteUrl);
  if (!parsed) return null;
  const { projectPath } = parsed;

  for (const provider of PROVIDER_NAMES) {
    const raw = configured?.[provider];
    if (!raw) continue;
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    if (u.hostname.toLowerCase() !== parsed.hostname) continue;
    // An HTTP(S) remote must match the port too: a token never crosses to another origin.
    if (parsed.origin !== null && u.port !== parsed.port) continue;
    return { provider, baseUrl: stripTrailingSlash(raw), projectPath };
  }
  for (const provider of PROVIDER_NAMES) {
    const { url } = PROVIDERS[provider];
    if (parsed.hostname === new URL(url).hostname) return { provider, baseUrl: url, projectPath };
  }
  // A self-hosted GitLab nobody connected yet is known by its name alone.
  if (parsed.hostname.includes("gitlab")) {
    const baseUrl = parsed.origin ?? `https://${parsed.hostname}`;
    return { provider: "gitlab", baseUrl, projectPath };
  }
  return null;
}

type JsonObj = Record<string, unknown>;

function asObj(v: unknown, label: string): JsonObj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new GitHostError(`unexpected ${label} response`);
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

/** A host's API as one of its adapters reaches it: its name in errors, where it is, what signs a request. */
interface Api {
  readonly name: string;
  readonly base: string;
  readonly headers: Record<string, string>;
  readonly token: string;
  readonly fetchFn: typeof fetch;
}

/** One JSON request to a host's API: what it answered, or a `GitHostError` that holds no token. */
async function call(api: Api, pathname: string, init: RequestInit = {}): Promise<unknown> {
  const headers = new Headers(api.headers);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  let res: Response;
  try {
    res = await api.fetchFn(`${api.base}${pathname}`, {
      ...init,
      headers,
      redirect: "error", // the token header would go to wherever the host sent us
      signal: init.signal ?? AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (e) {
    if (e instanceof Error && /redirect/i.test(errorText(e.cause))) {
      throw new GitHostError(
        `${new URL(api.base).host} answered with a redirect: the project moved, update the repo's remote`,
      );
    }
    throw new HostDown(`${api.name} request failed: ${scrubToken(errorText(e), api.token)}`);
  }
  if (!res.ok) {
    let body = "";
    try {
      body = scrubToken((await res.text()).trim().slice(0, 300), api.token);
    } catch {
      // an error body that cannot be read: the status says enough
    }
    throw new GitHostError(`${api.name} HTTP ${res.status}${body ? `: ${body}` : ""}`, res.status);
  }
  try {
    return await res.json();
  } catch (e) {
    throw new GitHostError(
      `${api.name} invalid JSON: ${scrubToken(errorText(e), api.token)}`,
      res.status,
    );
  }
}

const gitlabApi = (baseUrl: string, token: string, fetchFn: typeof fetch): Api => ({
  name: "GitLab",
  base: `${stripTrailingSlash(baseUrl)}/api/v4`,
  headers: { "PRIVATE-TOKEN": token, Accept: "application/json" },
  token,
  fetchFn,
});

/** github.com answers at its own API host, an Enterprise server under `/api/v3`. */
function githubApi(baseUrl: string, token: string, fetchFn: typeof fetch): Api {
  const clean = stripTrailingSlash(baseUrl);
  let cloud = false;
  try {
    cloud = new URL(clean).hostname.toLowerCase() === "github.com";
  } catch {
    cloud = false;
  }
  return {
    name: "GitHub",
    base: cloud ? "https://api.github.com" : `${clean}/api/v3`,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    token,
    fetchFn,
  };
}

/** GitLab's REST API v4 for one project (gitlab.com and self-hosted, nested subgroups too). */
export class GitLabHost implements GitHost {
  readonly provider: GitProvider = "gitlab";
  private readonly api: Api;
  private readonly project: string;

  constructor(baseUrl: string, projectPath: string, token: string, fetchFn: typeof fetch = fetch) {
    this.api = gitlabApi(baseUrl, token, fetchFn);
    this.project = `/projects/${encodeURIComponent(projectPath)}`;
  }

  private mapMR(raw: unknown): FeaturePR {
    const d = asObj(raw, "GitLab MR");
    const rawState = String(d.state ?? "opened");
    const state: PRState =
      rawState === "merged" ? "merged" : rawState === "closed" ? "closed" : "open";
    const mergedBy = nestedStr(d.merged_by, "username") ?? nestedStr(d.merge_user, "username");
    const number = Number(d.iid);
    return {
      provider: "gitlab",
      number,
      ref: prRef("gitlab", number),
      url: safeHttpUrl(d.web_url),
      state,
      branch: String(d.source_branch ?? ""),
      base: String(d.target_branch ?? ""),
      merged_by: mergedBy,
      merged_at: strOrNull(d.merged_at),
      merge_commit: strOrNull(d.merge_commit_sha),
    };
  }

  async findOpenPR(branch: string, base: string): Promise<FeaturePR | null> {
    const qs = new URLSearchParams({
      state: "opened",
      source_branch: branch,
      target_branch: base,
    });
    const data = await call(this.api, `${this.project}/merge_requests?${qs.toString()}`);
    if (!Array.isArray(data) || data.length === 0) return null;
    return this.mapMR(data[0]);
  }

  async createPR(input: CreatePRInput): Promise<FeaturePR> {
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
    const data = await call(this.api, `${this.project}/merge_requests`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return this.mapMR(data);
  }

  async getPR(number: number): Promise<FeaturePR> {
    return this.mapMR(await call(this.api, `${this.project}/merge_requests/${number}`));
  }
}

/** GitHub's REST API v3 for one repository (github.com and GitHub Enterprise). */
export class GitHubHost implements GitHost {
  readonly provider: GitProvider = "github";
  private readonly api: Api;
  private readonly owner: string;
  private readonly repo: string;

  constructor(baseUrl: string, projectPath: string, token: string, fetchFn: typeof fetch = fetch) {
    this.api = githubApi(baseUrl, token, fetchFn);
    const parts = projectPath.split("/").map((s) => encodeURIComponent(s));
    this.owner = parts[0] ?? "";
    this.repo = `/repos/${parts.join("/")}`;
  }

  private mapPR(raw: unknown): FeaturePR {
    const d = asObj(raw, "GitHub PR");
    const merged = d.merged === true || strOrNull(d.merged_at) !== null;
    const state: PRState = merged ? "merged" : d.state === "closed" ? "closed" : "open";
    const number = Number(d.number);
    return {
      provider: "github",
      number,
      ref: prRef("github", number),
      url: safeHttpUrl(d.html_url),
      state,
      branch: nestedStr(d.head, "ref") ?? "",
      base: nestedStr(d.base, "ref") ?? "",
      merged_by: nestedStr(d.merged_by, "login"),
      merged_at: strOrNull(d.merged_at),
      merge_commit: strOrNull(d.merge_commit_sha),
    };
  }

  async findOpenPR(branch: string, base: string): Promise<FeaturePR | null> {
    const qs = new URLSearchParams({
      state: "open",
      head: `${this.owner}:${branch}`,
      base,
    });
    const data = await call(this.api, `${this.repo}/pulls?${qs.toString()}`);
    if (!Array.isArray(data) || data.length === 0) return null;
    return this.mapPR(data[0]);
  }

  async createPR(input: CreatePRInput): Promise<FeaturePR> {
    const data = await call(this.api, `${this.repo}/pulls`, {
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
        await call(this.api, `${this.repo}/issues/${pr.number}/labels`, {
          method: "POST",
          body: JSON.stringify({ labels: [...input.labels] }),
        });
      } catch {
        // The request is open already: a label the token may not set must not fail the shipping.
      }
    }
    return pr;
  }

  async getPR(number: number): Promise<FeaturePR> {
    return this.mapPR(await call(this.api, `${this.repo}/pulls/${number}`));
  }
}

async function gitlabAccount(baseUrl: string, token: string, fetchFn: typeof fetch) {
  const d = asObj(await call(gitlabApi(baseUrl, token, fetchFn), "/user"), "GitLab user");
  const user = strOrNull(d.username);
  if (!user) throw new GitHostError("GitLab did not return a username");
  return user;
}

async function githubAccount(baseUrl: string, token: string, fetchFn: typeof fetch) {
  const d = asObj(await call(githubApi(baseUrl, token, fetchFn), "/user"), "GitHub user");
  const user = strOrNull(d.login);
  if (!user) throw new GitHostError("GitHub did not return a login");
  return user;
}

export const PROVIDERS: Record<GitProvider, Provider> = {
  gitlab: {
    url: "https://gitlab.com",
    pushUser: "oauth2",
    request: "MR",
    mark: "!",
    page: "-/merge_requests",
    account: gitlabAccount,
    host: (ref, token, fetchFn) => new GitLabHost(ref.baseUrl, ref.projectPath, token, fetchFn),
  },
  github: {
    url: "https://github.com",
    pushUser: "x-access-token",
    request: "PR",
    mark: "#",
    page: "pull",
    account: githubAccount,
    host: (ref, token, fetchFn) => new GitHubHost(ref.baseUrl, ref.projectPath, token, fetchFn),
  },
};

/** The hosts' names, in the order they are listed everywhere. */
export const PROVIDER_NAMES = Object.keys(PROVIDERS) as GitProvider[];

export const isProvider = (word: string | undefined): word is GitProvider =>
  word !== undefined && Object.hasOwn(PROVIDERS, word);

/** A request to merge as its host writes it: `!12` on GitLab, `#12` on GitHub. */
export const prRef = (provider: GitProvider, number: number): string =>
  `${PROVIDERS[provider].mark}${number}`;

/** The same with what the host calls it: `MR !12`, `PR #12`. */
export const prLabel = (provider: GitProvider, number: number): string =>
  `${PROVIDERS[provider].request} ${prRef(provider, number)}`;

/** The hosts themselves, over `fetchFn`. */
export const realHosts = (fetchFn: typeof fetch = fetch): Hosts => ({
  account: (provider, baseUrl, token) => PROVIDERS[provider].account(baseUrl, token, fetchFn),
  host: (ref, token) => PROVIDERS[ref.provider].host(ref, token, fetchFn),
  gitUrl: (ref) => `${stripTrailingSlash(ref.baseUrl)}/${ref.projectPath}.git`,
});

/** `text` without `token`, however it was written: as it is, URL-encoded, or inside a Basic header. */
export function scrubToken(text: string, token: string): string {
  if (!token) return text;
  let out = text.replaceAll(token, "[redacted]");
  const encoded = encodeURIComponent(token);
  if (encoded !== token) out = out.replaceAll(encoded, "[redacted]");
  for (const provider of PROVIDER_NAMES) {
    const basic = Buffer.from(`${PROVIDERS[provider].pushUser}:${token}`, "utf-8");
    out = out.replaceAll(basic.toString("base64"), "[redacted]");
  }
  return out;
}

/** One project's requests kept in memory, and the account behind any token: the hosts of a test. */
export class FakeGitHost implements GitHost {
  readonly provider: GitProvider;
  private readonly baseUrl: string;
  private readonly projectPath: string;
  private readonly user: string;
  /** where the project's git is: a test's bare repository */
  private readonly gitUrl: string;
  private nextNum = 1;
  private readonly prs = new Map<number, FeaturePR>();
  private readonly failures: Error[] = [];
  createCalls = 0;

  constructor(
    provider: GitProvider = "gitlab",
    opts: { baseUrl?: string; projectPath?: string; user?: string; gitUrl?: string } = {},
  ) {
    this.provider = provider;
    this.baseUrl = stripTrailingSlash(opts.baseUrl ?? PROVIDERS[provider].url);
    this.projectPath = opts.projectPath ?? "acme/app";
    this.user = opts.user ?? "tester";
    this.gitUrl = opts.gitUrl ?? `${this.baseUrl}/${this.projectPath}.git`;
  }

  /** This fake as every host there is: any token is `user`'s, any project is this one. */
  hosts(): Hosts {
    return {
      account: async () => {
        this.maybeFail();
        return this.user;
      },
      host: () => this,
      gitUrl: () => this.gitUrl,
    };
  }

  failNext(err: Error): void {
    this.failures.push(err);
  }

  private maybeFail(): void {
    const err = this.failures.shift();
    if (err) throw err;
  }

  async findOpenPR(branch: string, base: string): Promise<FeaturePR | null> {
    this.maybeFail();
    for (const pr of this.prs.values()) {
      if (pr.state === "open" && pr.branch === branch && pr.base === base) return { ...pr };
    }
    return null;
  }

  async createPR(input: CreatePRInput): Promise<FeaturePR> {
    this.maybeFail();
    this.createCalls++;
    const num = this.nextNum++;
    const seg = PROVIDERS[this.provider].page;
    const pr: FeaturePR = {
      provider: this.provider,
      number: num,
      ref: prRef(this.provider, num),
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

  async getPR(number: number): Promise<FeaturePR> {
    this.maybeFail();
    const pr = this.prs.get(number);
    if (!pr) throw new GitHostError(`PR #${number} not found`, 404);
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
