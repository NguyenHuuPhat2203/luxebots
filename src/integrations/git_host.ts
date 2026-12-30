/**
 * GitLab and GitHub as the place a pushed branch becomes a request to merge: what differs
 * between the two (`PROVIDERS`), a remote URL read as a project of one of them (`parseRemote`),
 * the account behind a token and the requests of one project (`Hosts`, `GitHost`; `FakeGitHost`
 * for tests), with how an open one stands: its CI and its conflicts (`PRHealth`). No token
 * leaves in an error (`scrubToken`).
 */
import { stripVTControlCharacters } from "node:util";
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
export class HostDownError extends GitHostError {
  override name = "HostDown";

  override get transient(): boolean {
    return true;
  }
}

/** A run of a host's CI that failed: a workflow run on GitHub, a pipeline on GitLab. */
export interface FailedRun {
  readonly id: number;
  readonly name: string;
  readonly url: string;
}

/** How an open request stands on its host. */
export interface PRHealth {
  /** the commit its CI runs on */
  readonly head: string;
  /** how the CI of `head` ended; null: it has none, it still runs, or it may not be read (`unread`) */
  readonly checks: "passed" | "failed" | null;
  readonly failed: readonly FailedRun[];
  /** it cannot be merged as it is, since its base changed the same lines; null: the host is still working it out */
  readonly conflict: boolean | null;
  /** why the CI could not be read ("" when it was) */
  readonly unread: string;
}

/** The requests to merge of one project on one host. */
export interface GitHost {
  readonly provider: GitProvider;
  findOpenPR(branch: string, base: string): Promise<FeaturePR | null>;
  createPR(input: CreatePRInput): Promise<FeaturePR>;
  getPR(number: number): Promise<FeaturePR>;
  /** The request's text as it is now (a human may have edited it), and a new one in its place. */
  description(number: number): Promise<string>;
  setDescription(number: number, text: string): Promise<void>;
  health(number: number): Promise<PRHealth>;
  /** What failed in those runs, for an agent to read: each failed job with the end of its log. */
  failedJobs(runs: readonly FailedRun[]): Promise<string>;
  /**
   * The repo bot's reading: the comments created at or after `since` (ISO), oldest first, and
   * the reviews of the requests `prs`. ponytail: one page of 100 for each kind, which a poll
   * interval never fills; the bot moves `since` on, so a busy project is read over several polls.
   */
  comments(since: string, prs: readonly number[]): Promise<HostComment[]>;
  /** Whether the comment's author may write to the project: the bot acts on no one else's word. */
  canWrite(c: HostComment): Promise<boolean>;
  issue(number: number): Promise<HostIssue>;
  comment(number: number, on: "issue" | "pr", body: string): Promise<void>;
}

/** A comment, or a review, on an issue or a request to merge, as the repo bot reads it. */
export interface HostComment {
  /** unique in the project: prefixed by kind on GitHub (`ic:`, `rc:`, `rv:`), `note:` on GitLab */
  readonly id: string;
  /** the issue's or the request's number */
  readonly number: number;
  readonly on: "issue" | "pr";
  readonly author: string;
  readonly authorId: number | null;
  /** GitHub's `author_association` (OWNER, MEMBER, NONE, ...); null: the host has none */
  readonly association: string | null;
  readonly body: string;
  readonly createdAt: string;
  /** a review that asks for changes; null: any other comment */
  readonly review: "changes_requested" | null;
  readonly url: string;
}

/** An issue, as a feature is started from it. */
export interface HostIssue {
  readonly title: string;
  readonly body: string;
  readonly url: string;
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

type JsonObject = Record<string, unknown>;

function asObj(v: unknown, label: string): JsonObject {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new GitHostError(`unexpected ${label} response`);
  }
  return v as JsonObject;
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
  return strOrNull((obj as JsonObject)[key]);
}

function nestedNum(obj: unknown, key: string): number | null {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return null;
  const v = (obj as JsonObject)[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** The number a URL ends with (`.../issues/12`), null when it ends with none. */
function trailingNumber(url: unknown): number | null {
  const m = typeof url === "string" ? /\/(\d+)$/.exec(url) : null;
  return m ? Number(m[1]) : null;
}

/** A comment written on a line of the diff, with where: its text alone does not say. */
const withLineLocation = (file: string | null, line: number | null, body: string): string =>
  file === null ? body : `\`${file}${line === null ? "" : `:${line}`}\`: ${body}`;

/** What GitHub calls the permission levels that may write. */
const WRITE_LEVELS = ["admin", "maintain", "write"];

/** A host's API as one of its adapters reaches it: its name in errors, where it is, what signs a request. */
interface Api {
  readonly name: string;
  readonly base: string;
  readonly headers: Record<string, string>;
  readonly token: string;
  readonly fetchFn: typeof fetch;
}

/** One JSON request to a host's API: what it answered, or a `GitHostError` that holds no token. */
async function callApi(api: Api, pathname: string, init: RequestInit = {}): Promise<unknown> {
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
    throw new HostDownError(`${api.name} request failed: ${scrubToken(errorText(e), api.token)}`);
  }
  if (!res.ok) {
    let body = "";
    try {
      const text = (await res.text()).trim();
      body = scrubToken(errorMessageOf(text).slice(0, 300), api.token);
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

const LOG_BYTES = 64 * 1024;
const LOG_LINES = 60;
const LOG_CHARS = 4000;
/** How many failed jobs are told, with their logs: the rest seldom say more. */
const LOGS = 3;

/** The end of a job's log, "" when it cannot be read. The host may answer with a signed address elsewhere: no token goes along. */
async function logTail(api: Api, pathname: string): Promise<string> {
  try {
    const signal = AbortSignal.timeout(HTTP_TIMEOUT_MS);
    const { headers } = api;
    let res = await api.fetchFn(`${api.base}${pathname}`, { headers, redirect: "manual", signal });
    const to = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && to && /^https:\/\//i.test(to)) {
      res = await api.fetchFn(to, { redirect: "error", signal });
    }
    if (!res.ok || res.body === null) return "";
    let end = Buffer.alloc(0);
    for await (const part of res.body) end = Buffer.concat([end, part]).subarray(-LOG_BYTES);
    return scrubToken(cleanLog(end.toString("utf-8")), api.token);
  } catch {
    return ""; // the job's name and address are told all the same
  }
}

/** A CI log's last lines up to its last error, without colours, timestamps and the runner's own marks. */
function cleanLog(text: string): string {
  const lines = stripVTControlCharacters(text)
    .replace(/section_(?:start|end):\d+:[^\r\n]*\r?/g, "")
    .split(/\r\n|\n|\r/)
    .map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "").trimEnd())
    .filter((l) => l !== "");
  const last = lines.findLastIndex((l) => l.startsWith("##[error]")); // what follows is GitHub's cleaning up
  const kept = lines.slice(0, last < 0 ? undefined : last + 1).slice(-LOG_LINES);
  return kept.join("\n").slice(-LOG_CHARS);
}

/** The failed jobs as an agent reads them. */
async function toldJobs(
  api: Api,
  jobs: readonly { name: string; steps: string[]; url: string; log: string }[],
): Promise<string> {
  const out: string[] = [];
  for (const j of jobs.slice(0, LOGS)) {
    const at = j.steps.length > 0 ? ` at ${j.steps.join(", ")}` : "";
    const log = await logTail(api, j.log);
    out.push(
      `Job "${j.name}" failed${at} (${j.url})${log ? `. The end of its log:\n${log}` : "; its log could not be read"}`,
    );
  }
  if (jobs.length > LOGS) {
    out.push(
      `Also failed: ${jobs
        .slice(LOGS)
        .map((j) => j.name)
        .join(", ")}`,
    );
  }
  return out.join("\n\n");
}

/** What an error body says: the `message` both hosts answer in JSON (GitHub `Bad credentials`, GitLab `401 Unauthorized`), else the body itself. */
function errorMessageOf(text: string): string {
  try {
    const m = (JSON.parse(text) as { message?: unknown }).message;
    return typeof m === "string" ? m : text;
  } catch {
    return text;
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
  private readonly web: string;

  constructor(baseUrl: string, projectPath: string, token: string, fetchFn: typeof fetch = fetch) {
    this.api = gitlabApi(baseUrl, token, fetchFn);
    this.project = `/projects/${encodeURIComponent(projectPath)}`;
    this.web = `${stripTrailingSlash(baseUrl)}/${projectPath}`;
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
      mergedBy,
      mergedAt: strOrNull(d.merged_at),
      mergeCommit: strOrNull(d.merge_commit_sha),
    };
  }

  async findOpenPR(branch: string, base: string): Promise<FeaturePR | null> {
    const qs = new URLSearchParams({
      state: "opened",
      source_branch: branch,
      target_branch: base,
    });
    const data = await callApi(this.api, `${this.project}/merge_requests?${qs.toString()}`);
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
    const data = await callApi(this.api, `${this.project}/merge_requests`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return this.mapMR(data);
  }

  async getPR(number: number): Promise<FeaturePR> {
    return this.mapMR(await callApi(this.api, `${this.project}/merge_requests/${number}`));
  }

  async description(number: number): Promise<string> {
    const d = await callApi(this.api, `${this.project}/merge_requests/${number}`);
    return strOrNull(asObj(d, "GitLab MR").description) ?? "";
  }

  async setDescription(number: number, text: string): Promise<void> {
    await callApi(this.api, `${this.project}/merge_requests/${number}`, {
      method: "PUT",
      body: JSON.stringify({ description: text }),
    });
  }

  async health(number: number): Promise<PRHealth> {
    const d = asObj(
      await callApi(this.api, `${this.project}/merge_requests/${number}`),
      "GitLab MR",
    );
    const p = d.head_pipeline;
    // just after a push it is still the pipeline of the commit before; one of the merged result has a commit of its own
    const own = nestedStr(p, "sha") === d.sha || nestedStr(p, "ref")?.endsWith("/merge") === true;
    const status = own ? nestedStr(p, "status") : null;
    const checks = status === "failed" ? "failed" : status === "success" ? "passed" : null;
    const busy = ["checking", "unchecked", "preparing"].includes(String(d.detailed_merge_status));
    const id = nestedNum(p, "id");
    const url = safeHttpUrl(nestedStr(p, "web_url"));
    return {
      head: strOrNull(d.sha) ?? "",
      checks,
      failed: checks === "failed" && id !== null ? [{ id, name: `pipeline ${id}`, url }] : [],
      conflict: d.has_conflicts === true ? true : busy ? null : false,
      unread: "",
    };
  }

  async failedJobs(runs: readonly FailedRun[]): Promise<string> {
    const jobs: Parameters<typeof toldJobs>[1][number][] = [];
    for (const { id } of runs) {
      const q = "scope[]=failed&per_page=100";
      const data = await callApi(this.api, `${this.project}/pipelines/${id}/jobs?${q}`);
      if (!Array.isArray(data)) throw new GitHostError("unexpected GitLab jobs response");
      for (const d of data.map((x) => asObj(x, "GitLab job"))) {
        if (d.allow_failure === true) continue;
        jobs.push({
          name: strOrNull(d.name) ?? "job",
          steps: [],
          url: safeHttpUrl(d.web_url),
          log: `${this.project}/jobs/${d.id}/trace`,
        });
      }
    }
    return toldJobs(this.api, jobs);
  }

  async comments(since: string, _prs: readonly number[]): Promise<HostComment[]> {
    // `after` is a day, exclusive: the day before, then the exact time here
    const day = new Date(Date.parse(since) - 86_400_000).toISOString().slice(0, 10);
    const qs = new URLSearchParams({
      action: "commented",
      after: day,
      sort: "asc",
      per_page: "100",
    }).toString();
    const events = await callApi(this.api, `${this.project}/events?${qs}`);
    if (!Array.isArray(events)) throw new GitHostError("unexpected GitLab events response");
    const out: HostComment[] = [];
    for (const e of events) {
      const note = asObj(asObj(e, "GitLab event").note, "GitLab note");
      const type = note.noteable_type;
      const number = Number(note.noteable_iid);
      const created = strOrNull(note.created_at) ?? "";
      if (
        (type !== "Issue" && type !== "MergeRequest") ||
        note.system === true ||
        !Number.isInteger(number) ||
        !(Date.parse(created) >= Date.parse(since))
      ) {
        continue;
      }
      const on = type === "Issue" ? "issue" : "pr";
      out.push({
        id: `note:${note.id}`,
        number,
        on,
        author: nestedStr(note.author, "username") ?? "",
        authorId: nestedNum(note.author, "id"),
        association: null,
        body: withLineLocation(
          nestedStr(note.position, "new_path"),
          nestedNum(note.position, "new_line"),
          typeof note.body === "string" ? note.body : "",
        ),
        createdAt: created,
        review: null,
        url: `${this.web}/-/${on === "issue" ? "issues" : "merge_requests"}/${number}#note_${note.id}`,
      });
    }
    return out.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  }

  async canWrite(c: HostComment): Promise<boolean> {
    if (c.authorId === null) return false;
    try {
      const d = asObj(
        await callApi(this.api, `${this.project}/members/all/${c.authorId}`),
        "GitLab member",
      );
      return Number(d.access_level) >= 30; // developer
    } catch (e) {
      if (e instanceof GitHostError && e.status === 404) return false;
      throw e;
    }
  }

  async issue(number: number): Promise<HostIssue> {
    const d = asObj(await callApi(this.api, `${this.project}/issues/${number}`), "GitLab issue");
    return {
      title: strOrNull(d.title) ?? "",
      body: typeof d.description === "string" ? d.description : "",
      url: safeHttpUrl(d.web_url),
    };
  }

  async comment(number: number, on: "issue" | "pr", body: string): Promise<void> {
    const kind = on === "issue" ? "issues" : "merge_requests";
    await callApi(this.api, `${this.project}/${kind}/${number}/notes`, {
      method: "POST",
      body: JSON.stringify({ body }),
    });
  }
}

/** How a workflow run or a job of GitHub Actions ends when it did not do its work. */
const FAILED = ["failure", "timed_out", "startup_failure"];

/** A comment on a line of a GitHub diff; `original_line` when the line is gone since. */
const lineComment = (d: JsonObject): string =>
  withLineLocation(
    strOrNull(d.path),
    nestedNum(d, "line") ?? nestedNum(d, "original_line"),
    typeof d.body === "string" ? d.body : "",
  );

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
      mergedBy: nestedStr(d.merged_by, "login"),
      mergedAt: strOrNull(d.merged_at),
      mergeCommit: strOrNull(d.merge_commit_sha),
    };
  }

  async findOpenPR(branch: string, base: string): Promise<FeaturePR | null> {
    const qs = new URLSearchParams({
      state: "open",
      head: `${this.owner}:${branch}`,
      base,
    });
    const data = await callApi(this.api, `${this.repo}/pulls?${qs.toString()}`);
    if (!Array.isArray(data) || data.length === 0) return null;
    return this.mapPR(data[0]);
  }

  async createPR(input: CreatePRInput): Promise<FeaturePR> {
    const data = await callApi(this.api, `${this.repo}/pulls`, {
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
        await callApi(this.api, `${this.repo}/issues/${pr.number}/labels`, {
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
    return this.mapPR(await callApi(this.api, `${this.repo}/pulls/${number}`));
  }

  async description(number: number): Promise<string> {
    const d = await callApi(this.api, `${this.repo}/pulls/${number}`);
    return strOrNull(asObj(d, "GitHub PR").body) ?? "";
  }

  async setDescription(number: number, text: string): Promise<void> {
    await callApi(this.api, `${this.repo}/pulls/${number}`, {
      method: "PATCH",
      body: JSON.stringify({ body: text }),
    });
  }

  /**
   * ponytail: GitHub Actions only. Another CI reports check runs, which a fine-grained token
   * cannot read at all; read `/commits/<sha>/check-runs` too when GitHub gives it that right.
   */
  async health(number: number): Promise<PRHealth> {
    const d = asObj(await callApi(this.api, `${this.repo}/pulls/${number}`), "GitHub PR");
    const head = nestedStr(d.head, "sha") ?? "";
    const merging = String(d.mergeable_state);
    const conflict = merging === "dirty" ? true : d.mergeable == null ? null : false;
    let runs: JsonObject[];
    try {
      const q = new URLSearchParams({ head_sha: head, per_page: "100" });
      const got = asObj(await callApi(this.api, `${this.repo}/actions/runs?${q}`), "GitHub runs");
      runs = Array.isArray(got.workflow_runs)
        ? got.workflow_runs.map((r) => asObj(r, "GitHub run"))
        : [];
    } catch (e) {
      if (!(e instanceof GitHostError) || (e.status !== 403 && e.status !== 404)) throw e;
      const unread = `the token may not read GitHub Actions (give it Actions: read): ${e.message}`;
      return { head, checks: null, failed: [], conflict, unread };
    }
    // a workflow that runs for the push and for the pull request fails twice the same way: its newest run (they come first) is told
    const workflow = (r: JsonObject) => r.workflow_id ?? r.name;
    const failed = runs
      .filter((r) => FAILED.includes(String(r.conclusion)))
      .filter((r, i, all) => all.findIndex((x) => workflow(x) === workflow(r)) === i)
      .map((r) => ({
        id: Number(r.id),
        name: strOrNull(r.name) ?? "workflow",
        url: safeHttpUrl(r.html_url),
      }));
    const over = runs.length > 0 && runs.every((r) => r.status === "completed");
    const passed = runs.some((r) => r.conclusion === "success"); // all skipped or cancelled says nothing
    const checks = !over ? null : failed.length > 0 ? "failed" : passed ? "passed" : null;
    return { head, checks, failed: checks === "failed" ? failed : [], conflict, unread: "" };
  }

  async failedJobs(runs: readonly FailedRun[]): Promise<string> {
    const jobs: Parameters<typeof toldJobs>[1][number][] = [];
    for (const { id } of runs) {
      const q = "filter=latest&per_page=100";
      const got = asObj(
        await callApi(this.api, `${this.repo}/actions/runs/${id}/jobs?${q}`),
        "GitHub jobs",
      );
      for (const x of Array.isArray(got.jobs) ? got.jobs : []) {
        const d = asObj(x, "GitHub job");
        if (!FAILED.includes(String(d.conclusion))) continue;
        const steps = (Array.isArray(d.steps) ? d.steps : []).filter(
          (s) => nestedStr(s, "conclusion") === "failure",
        );
        jobs.push({
          name: strOrNull(d.name) ?? "job",
          steps: steps.map((s) => `"${nestedStr(s, "name") ?? "a step"}"`),
          url: safeHttpUrl(d.html_url),
          log: `${this.repo}/actions/jobs/${d.id}/logs`,
        });
      }
    }
    return toldJobs(this.api, jobs);
  }

  private mapComment(
    d: JsonObject,
    id: string,
    number: number,
    on: "issue" | "pr",
    review: HostComment["review"] = null,
  ): HostComment {
    return {
      id,
      number,
      on,
      author: nestedStr(d.user, "login") ?? "",
      authorId: nestedNum(d.user, "id"),
      association: strOrNull(d.author_association),
      body: typeof d.body === "string" ? d.body : "",
      createdAt: strOrNull(d.created_at) ?? strOrNull(d.submitted_at) ?? "",
      review,
      url: safeHttpUrl(d.html_url),
    };
  }

  private async list(pathname: string): Promise<JsonObject[]> {
    const data = await callApi(this.api, pathname);
    if (!Array.isArray(data)) throw new GitHostError("unexpected GitHub comments response");
    return data.map((d) => asObj(d, "GitHub comment"));
  }

  async comments(since: string, prs: readonly number[]): Promise<HostComment[]> {
    const qs = new URLSearchParams({
      since,
      sort: "created",
      direction: "asc",
      per_page: "100",
    }).toString();
    const out: HostComment[] = [];
    for (const d of await this.list(`${this.repo}/issues/comments?${qs}`)) {
      const number = trailingNumber(d.issue_url);
      if (number === null) continue;
      const onPr = safeHttpUrl(d.html_url).includes("/pull/");
      out.push(this.mapComment(d, `ic:${d.id}`, number, onPr ? "pr" : "issue"));
    }
    const lines = await this.list(`${this.repo}/pulls/comments?${qs}`);
    /** the reviews that ask for changes: each carries its own line comments */
    const asking = new Set<unknown>();
    for (const number of prs) {
      const reviews = `${this.repo}/pulls/${number}/reviews`;
      for (const d of await this.list(`${reviews}?per_page=100`)) {
        if (!(Date.parse(strOrNull(d.submitted_at) ?? "") >= Date.parse(since))) continue;
        const asked = d.state === "CHANGES_REQUESTED" ? "changes_requested" : null;
        const c = this.mapComment(d, `rv:${d.id}`, number, "pr", asked);
        if (asked === null) {
          out.push(c);
          continue;
        }
        asking.add(d.id);
        const said = await this.list(`${reviews}/${d.id}/comments?per_page=100`);
        const body = [c.body, ...said.map(lineComment)].filter((t) => t !== "").join("\n");
        out.push({ ...c, body });
      }
    }
    for (const d of lines) {
      const number = trailingNumber(d.pull_request_url);
      if (number === null || asking.has(d.pull_request_review_id)) continue;
      out.push(this.mapComment({ ...d, body: lineComment(d) }, `rc:${d.id}`, number, "pr"));
    }
    return out.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  }

  async canWrite(c: HostComment): Promise<boolean> {
    // the association is a cheap first look; only the permission says what the account may do
    if (!["OWNER", "MEMBER", "COLLABORATOR"].includes(c.association ?? "")) return false;
    try {
      const d = asObj(
        await callApi(
          this.api,
          `${this.repo}/collaborators/${encodeURIComponent(c.author)}/permission`,
        ),
        "GitHub permission",
      );
      return [d.permission, d.role_name].some((p) => WRITE_LEVELS.includes(String(p)));
    } catch (e) {
      if (e instanceof GitHostError && e.status === 404) return false;
      throw e;
    }
  }

  async issue(number: number): Promise<HostIssue> {
    const d = asObj(await callApi(this.api, `${this.repo}/issues/${number}`), "GitHub issue");
    return {
      title: strOrNull(d.title) ?? "",
      body: typeof d.body === "string" ? d.body : "",
      url: safeHttpUrl(d.html_url),
    };
  }

  async comment(number: number, _on: "issue" | "pr", body: string): Promise<void> {
    // a pull request's conversation is its issue's
    await callApi(this.api, `${this.repo}/issues/${number}/comments`, {
      method: "POST",
      body: JSON.stringify({ body }),
    });
  }
}

async function gitlabAccount(baseUrl: string, token: string, fetchFn: typeof fetch) {
  const d = asObj(await callApi(gitlabApi(baseUrl, token, fetchFn), "/user"), "GitLab user");
  const user = strOrNull(d.username);
  if (!user) throw new GitHostError("GitLab did not return a username");
  return user;
}

async function githubAccount(baseUrl: string, token: string, fetchFn: typeof fetch) {
  const d = asObj(await callApi(githubApi(baseUrl, token, fetchFn), "/user"), "GitHub user");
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
  /** what each request was opened with, in order */
  readonly created: CreatePRInput[] = [];
  private readonly held: HostComment[] = [];
  private readonly writers = new Set<string>();
  private readonly issues = new Map<number, HostIssue>();
  /** what the bot said, in order */
  readonly replies: { number: number; on: "issue" | "pr"; body: string }[] = [];
  private readonly stands = new Map<number, PRHealth>();
  /** the text of each request, as the host holds it */
  readonly texts = new Map<number, string>();
  /** how many times the bot read the comments, and the requests it asked the reviews of last */
  commentCalls = 0;
  lastPrs: number[] = [];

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
    this.created.push(input);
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
      mergedBy: null,
      mergedAt: null,
      mergeCommit: null,
    };
    this.prs.set(num, pr);
    this.texts.set(num, input.body);
    return { ...pr };
  }

  async description(number: number): Promise<string> {
    return this.texts.get(number) ?? "";
  }

  async setDescription(number: number, text: string): Promise<void> {
    this.texts.set(number, text);
  }

  async getPR(number: number): Promise<FeaturePR> {
    this.maybeFail();
    const pr = this.prs.get(number);
    if (!pr) throw new GitHostError(`PR #${number} not found`, 404);
    return { ...pr };
  }

  /** how the request stands from now on (a test's); the fields not given: no CI, no conflict */
  setHealth(number: number, h: Partial<PRHealth>): void {
    const none = { head: "c0ffee", checks: null, failed: [], conflict: false, unread: "" };
    this.stands.set(number, { ...none, ...h });
  }

  async health(number: number): Promise<PRHealth> {
    if (!this.stands.has(number)) this.setHealth(number, {});
    return this.stands.get(number) as PRHealth;
  }

  async failedJobs(runs: readonly FailedRun[]): Promise<string> {
    return runs.map((r) => `Job "${r.name}" failed. The end of its log:\nboom`).join("\n\n");
  }

  /** a comment the project holds (a test's): the fields not given are an issue comment of a writer's */
  addComment(c: Partial<HostComment> & { number: number; body: string; createdAt: string }): void {
    this.held.push({
      id: `ic:${this.held.length + 1}`,
      on: "issue",
      author: "alice",
      authorId: 1,
      association: "OWNER",
      review: null,
      url: `${this.baseUrl}/${this.projectPath}/comment/${this.held.length + 1}`,
      ...c,
    });
  }

  /** `login` may write to the project (every other author may not) */
  allow(login: string): void {
    this.writers.add(login);
  }

  setIssue(number: number, issue: Partial<HostIssue> = {}): void {
    this.issues.set(number, {
      title: "An issue",
      body: "Its text",
      url: `${this.baseUrl}/${this.projectPath}/issues/${number}`,
      ...issue,
    });
  }

  async comments(since: string, prs: readonly number[]): Promise<HostComment[]> {
    this.maybeFail();
    this.commentCalls++;
    this.lastPrs = [...prs];
    return this.held
      .filter((c) => Date.parse(c.createdAt) >= Date.parse(since))
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  }

  async canWrite(c: HostComment): Promise<boolean> {
    this.maybeFail();
    return this.writers.has(c.author);
  }

  async issue(number: number): Promise<HostIssue> {
    this.maybeFail();
    const issue = this.issues.get(number);
    if (!issue) throw new GitHostError(`issue #${number} not found`, 404);
    return issue;
  }

  async comment(number: number, on: "issue" | "pr", body: string): Promise<void> {
    this.maybeFail();
    this.replies.push({ number, on, body });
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
      mergedBy,
      mergedAt,
      mergeCommit,
    });
  }

  markClosed(number: number): void {
    const pr = this.prs.get(number);
    if (!pr) throw new Error(`no PR ${number}`);
    this.prs.set(number, { ...pr, state: "closed" });
  }
}
