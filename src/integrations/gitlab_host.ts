import type { GitProvider, MergeRequest, MergeRequestState } from "../core/wire.ts";
import type { Json } from "../std/values.ts";
import {
  arrayOf,
  type FailedJob,
  HostApi,
  httpUrlOf,
  JustReadRequests,
  numberOf,
  objectOf,
  optionalObjectOf,
  stringOf,
  textOf,
  withLineLocation,
} from "./git_api.ts";
import {
  type FailedRun,
  type GitHost,
  GitHostError,
  type HostComment,
  type HostIssue,
  type MergeRequestHealth,
  type NewMergeRequest,
  prRef,
  stripTrailingSlash,
} from "./git_contract.ts";

const GITLAB_DEVELOPER_ACCESS = 30;
const GITLAB_MERGEABILITY_PENDING: ReadonlySet<string> = new Set([
  "checking",
  "unchecked",
  "preparing",
]);
const DAY_MS = 86_400_000;

interface GitLabUser {
  readonly id: number | null;
  readonly username: string | null;
}

interface GitLabPipeline {
  readonly id: number | null;
  readonly sha: string | null;
  readonly ref: string | null;
  readonly status: string | null;
  readonly web_url: string;
}

interface GitLabMergeRequest {
  readonly iid: number;
  readonly web_url: string;
  readonly state: string;
  readonly source_branch: string;
  readonly target_branch: string;
  readonly merged_by: GitLabUser;
  readonly merge_user: GitLabUser;
  readonly merged_at: string | null;
  readonly merge_commit_sha: string | null;
  readonly description: string | null;
  readonly sha: string | null;
  readonly head_pipeline: GitLabPipeline;
  readonly detailed_merge_status: string;
  readonly has_conflicts: boolean;
}

interface GitLabNote {
  readonly id: string;
  readonly body: string;
  readonly created_at: string;
  readonly noteable_type: string;
  readonly noteable_iid: number;
  readonly system: boolean;
  readonly author: GitLabUser;
  readonly position: { readonly new_path: string | null; readonly new_line: number | null };
}

interface GitLabJob {
  readonly id: string;
  readonly name: string | null;
  readonly web_url: string;
  readonly allow_failure: boolean;
}

function gitlabUserOf(value: unknown): GitLabUser {
  const user: Json = optionalObjectOf(value);
  return { id: numberOf(user.id), username: textOf(user.username) };
}

function gitlabPipelineOf(value: unknown): GitLabPipeline {
  const pipeline: Json = optionalObjectOf(value);
  return {
    id: numberOf(pipeline.id),
    sha: textOf(pipeline.sha),
    ref: textOf(pipeline.ref),
    status: textOf(pipeline.status),
    web_url: httpUrlOf(pipeline.web_url),
  };
}

function gitlabMergeRequestOf(value: unknown): GitLabMergeRequest {
  const request: Json = objectOf(value, "GitLab MR");
  return {
    iid: Number(request.iid),
    web_url: httpUrlOf(request.web_url),
    state: String(request.state ?? "opened"),
    source_branch: String(request.source_branch ?? ""),
    target_branch: String(request.target_branch ?? ""),
    merged_by: gitlabUserOf(request.merged_by),
    merge_user: gitlabUserOf(request.merge_user),
    merged_at: textOf(request.merged_at),
    merge_commit_sha: textOf(request.merge_commit_sha),
    description: textOf(request.description),
    sha: textOf(request.sha),
    head_pipeline: gitlabPipelineOf(request.head_pipeline),
    detailed_merge_status: String(request.detailed_merge_status),
    has_conflicts: request.has_conflicts === true,
  };
}

function gitlabNoteOf(value: unknown): GitLabNote {
  const note: Json = objectOf(objectOf(value, "GitLab event").note, "GitLab note");
  const position: Json = optionalObjectOf(note.position);
  return {
    id: String(note.id),
    body: stringOf(note.body),
    created_at: stringOf(note.created_at),
    noteable_type: stringOf(note.noteable_type),
    noteable_iid: Number(note.noteable_iid),
    system: note.system === true,
    author: gitlabUserOf(note.author),
    position: { new_path: textOf(position.new_path), new_line: numberOf(position.new_line) },
  };
}

function gitlabJobOf(value: unknown): GitLabJob {
  const job: Json = objectOf(value, "GitLab job");
  return {
    id: String(job.id),
    name: textOf(job.name),
    web_url: httpUrlOf(job.web_url),
    allow_failure: job.allow_failure === true,
  };
}

function requestStateOf(state: string): MergeRequestState {
  if (state === "merged") return "merged";
  return state === "closed" ? "closed" : "open";
}

function featureRequestOf(request: GitLabMergeRequest): MergeRequest {
  return {
    provider: "gitlab",
    number: request.iid,
    ref: prRef("gitlab", request.iid),
    url: request.web_url,
    state: requestStateOf(request.state),
    branch: request.source_branch,
    base: request.target_branch,
    mergedBy: request.merged_by.username ?? request.merge_user.username,
    mergedAt: request.merged_at,
    mergeCommit: request.merge_commit_sha,
  };
}

function isOwnPipeline(pipeline: GitLabPipeline, request: GitLabMergeRequest): boolean {
  return pipeline.sha === request.sha || pipeline.ref?.endsWith("/merge") === true;
}

function checksOf(request: GitLabMergeRequest): MergeRequestHealth["checks"] {
  const pipeline: GitLabPipeline = request.head_pipeline;
  if (!isOwnPipeline(pipeline, request)) return null;
  if (pipeline.status === "failed") return "failed";
  return pipeline.status === "success" ? "passed" : null;
}

function conflictOf(request: GitLabMergeRequest): boolean | null {
  if (request.has_conflicts) return true;
  return GITLAB_MERGEABILITY_PENDING.has(request.detailed_merge_status) ? null : false;
}

function healthOf(request: GitLabMergeRequest): MergeRequestHealth {
  const checks: MergeRequestHealth["checks"] = checksOf(request);
  const { id, web_url } = request.head_pipeline;
  return {
    head: request.sha ?? "",
    checks,
    failed:
      checks === "failed" && id !== null ? [{ id, name: `pipeline ${id}`, url: web_url }] : [],
    conflict: conflictOf(request),
    unread: "",
  };
}

export interface GitLabHostSettings {
  readonly baseUrl: string;
  readonly projectPath: string;
  readonly token: string;
  readonly fetchFn?: typeof fetch;
}

function gitlabApi(baseUrl: string, token: string, fetchFn: typeof fetch): HostApi {
  return new HostApi({
    name: "GitLab",
    baseUrl: `${stripTrailingSlash(baseUrl)}/api/v4`,
    headers: { "PRIVATE-TOKEN": token, Accept: "application/json" },
    token,
    fetchFn,
  });
}

export async function gitlabAccount(
  baseUrl: string,
  token: string,
  fetchFn: typeof fetch,
): Promise<string> {
  const user: Json = await gitlabApi(baseUrl, token, fetchFn).object("/user", "GitLab user");
  const { username } = gitlabUserOf(user);
  if (!username) throw new GitHostError("GitLab did not return a username");
  return username;
}

export class GitLabHost implements GitHost {
  readonly provider: GitProvider = "gitlab";
  private readonly api: HostApi;
  private readonly project: string;
  private readonly webUrl: string;
  private readonly justRead: JustReadRequests = new JustReadRequests();

  constructor({ baseUrl, projectPath, token, fetchFn = fetch }: GitLabHostSettings) {
    this.api = gitlabApi(baseUrl, token, fetchFn);
    this.project = `/projects/${encodeURIComponent(projectPath)}`;
    this.webUrl = `${stripTrailingSlash(baseUrl)}/${projectPath}`;
  }

  async findOpenMergeRequest(branch: string, base: string): Promise<MergeRequest | null> {
    const query: URLSearchParams = new URLSearchParams({
      state: "opened",
      source_branch: branch,
      target_branch: base,
    });
    const data: unknown = await this.api.request(`${this.project}/merge_requests?${query}`);
    const [first] = arrayOf(data);
    return first === undefined ? null : featureRequestOf(gitlabMergeRequestOf(first));
  }

  async openMergeRequest(input: NewMergeRequest): Promise<MergeRequest> {
    const isMarkedDraft: boolean = /^draft:/i.test(input.title);
    const payload: Json = {
      source_branch: input.branch,
      target_branch: input.base,
      title: input.draft && !isMarkedDraft ? `Draft: ${input.title}` : input.title,
      description: input.body,
      remove_source_branch: true,
    };
    if (input.labels && input.labels.length > 0) payload.labels = input.labels.join(",");
    const data: unknown = await this.api.write("POST", `${this.project}/merge_requests`, payload);
    return featureRequestOf(gitlabMergeRequestOf(data));
  }

  async mergeRequest(number: number): Promise<MergeRequest> {
    const data: unknown = await this.api.request(this.requestPath(number));
    this.justRead.keep(number, data);
    return featureRequestOf(gitlabMergeRequestOf(data));
  }

  async description(number: number): Promise<string> {
    const data: unknown = await this.api.request(this.requestPath(number));
    return gitlabMergeRequestOf(data).description ?? "";
  }

  async setDescription(number: number, text: string): Promise<void> {
    await this.api.write("PUT", this.requestPath(number), { description: text });
  }

  async health(number: number): Promise<MergeRequestHealth> {
    const data: unknown = await this.justRead.take(number, () =>
      this.api.request(this.requestPath(number)),
    );
    return healthOf(gitlabMergeRequestOf(data));
  }

  async failedJobs(runs: readonly FailedRun[]): Promise<string> {
    const jobs: FailedJob[] = [];
    for (const { id } of runs) jobs.push(...(await this.failedJobsOfPipeline(id)));
    return this.api.jobReport(jobs);
  }

  async comments(since: string, _requestNumbers: readonly number[]): Promise<HostComment[]> {
    const dayBefore: string = new Date(Date.parse(since) - DAY_MS).toISOString().slice(0, 10);
    const query: URLSearchParams = new URLSearchParams({
      action: "commented",
      after: dayBefore,
      sort: "asc",
      per_page: "100",
    });
    const events: unknown[] = await this.api.list(
      `${this.project}/events?${query}`,
      "GitLab events",
    );
    return events
      .map(gitlabNoteOf)
      .filter((note) => isAskedNote(note, since))
      .map((note) => this.hostCommentOf(note))
      .sort((first, second) => Date.parse(first.createdAt) - Date.parse(second.createdAt));
  }

  async canWrite(comment: HostComment): Promise<boolean> {
    if (comment.authorId === null) return false;
    try {
      const member: Json = await this.api.object(
        `${this.project}/members/all/${comment.authorId}`,
        "GitLab member",
      );
      return Number(member.access_level) >= GITLAB_DEVELOPER_ACCESS;
    } catch (error) {
      if (error instanceof GitHostError && error.status === 404) return false;
      throw error;
    }
  }

  async issue(number: number): Promise<HostIssue> {
    const issue: Json = await this.api.object(`${this.project}/issues/${number}`, "GitLab issue");
    return {
      title: stringOf(issue.title),
      body: stringOf(issue.description),
      url: httpUrlOf(issue.web_url),
    };
  }

  async comment(number: number, target: "issue" | "pr", body: string): Promise<void> {
    const collection: string = target === "issue" ? "issues" : "merge_requests";
    await this.api.write("POST", `${this.project}/${collection}/${number}/notes`, { body });
  }

  private requestPath(number: number): string {
    return `${this.project}/merge_requests/${number}`;
  }

  private async failedJobsOfPipeline(pipelineId: number): Promise<FailedJob[]> {
    const listed: unknown[] = await this.api.list(
      `${this.project}/pipelines/${pipelineId}/jobs?scope[]=failed&per_page=100`,
      "GitLab jobs",
    );
    return listed
      .map(gitlabJobOf)
      .filter((job) => !job.allow_failure)
      .map((job) => ({
        name: job.name ?? "job",
        steps: [],
        url: job.web_url,
        logPath: `${this.project}/jobs/${job.id}/trace`,
      }));
  }

  private hostCommentOf(note: GitLabNote): HostComment {
    const target: "issue" | "pr" = note.noteable_type === "Issue" ? "issue" : "pr";
    const collection: string = target === "issue" ? "issues" : "merge_requests";
    return {
      id: `note:${note.id}`,
      number: note.noteable_iid,
      target: target,
      author: note.author.username ?? "",
      authorId: note.author.id,
      association: null,
      body: withLineLocation(note.position.new_path, note.position.new_line, note.body),
      createdAt: note.created_at,
      review: null,
      url: `${this.webUrl}/-/${collection}/${note.noteable_iid}#note_${note.id}`,
    };
  }
}

function isAskedNote(note: GitLabNote, since: string): boolean {
  const isOnIssueOrRequest: boolean =
    note.noteable_type === "Issue" || note.noteable_type === "MergeRequest";
  return (
    isOnIssueOrRequest &&
    !note.system &&
    Number.isInteger(note.noteable_iid) &&
    Date.parse(note.created_at) >= Date.parse(since)
  );
}
