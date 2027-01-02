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

const GITHUB_FAILED_CONCLUSIONS: ReadonlySet<string> = new Set([
  "failure",
  "timed_out",
  "startup_failure",
]);
const GITHUB_WRITE_LEVELS: ReadonlySet<string> = new Set(["admin", "maintain", "write"]);
const GITHUB_MEMBER_ASSOCIATIONS: ReadonlySet<string> = new Set([
  "OWNER",
  "MEMBER",
  "COLLABORATOR",
]);

interface GitHubUser {
  readonly id: number | null;
  readonly login: string | null;
}

interface GitHubBranch {
  readonly ref: string | null;
  readonly sha: string | null;
}

interface GitHubPull {
  readonly number: number;
  readonly html_url: string;
  readonly state: string;
  readonly merged: boolean;
  readonly merged_at: string | null;
  readonly merged_by: GitHubUser;
  readonly merge_commit_sha: string | null;
  readonly head: GitHubBranch;
  readonly base: GitHubBranch;
  readonly body: string | null;
  readonly mergeable: boolean | null;
  readonly mergeable_state: string;
}

interface GitHubRun {
  readonly id: number;
  readonly name: string | null;
  readonly workflow_id: number | null;
  readonly status: string | null;
  readonly conclusion: string;
  readonly html_url: string;
}

interface GitHubStep {
  readonly name: string | null;
  readonly conclusion: string | null;
}

interface GitHubJob {
  readonly id: string;
  readonly name: string | null;
  readonly conclusion: string;
  readonly html_url: string;
  readonly steps: readonly GitHubStep[];
}

interface GitHubComment {
  readonly id: string;
  readonly user: GitHubUser;
  readonly author_association: string | null;
  readonly body: string;
  readonly created_at: string | null;
  readonly submitted_at: string | null;
  readonly html_url: string;
  readonly issue_url: string;
  readonly pull_request_url: string;
  readonly pull_request_review_id: string;
  readonly path: string | null;
  readonly line: number | null;
  readonly original_line: number | null;
  readonly state: string;
}

function githubUserOf(value: unknown): GitHubUser {
  const user: Json = optionalObjectOf(value);
  return { id: numberOf(user.id), login: textOf(user.login) };
}

function githubBranchOf(value: unknown): GitHubBranch {
  const branch: Json = optionalObjectOf(value);
  return { ref: textOf(branch.ref), sha: textOf(branch.sha) };
}

function githubPullOf(value: unknown): GitHubPull {
  const pull: Json = objectOf(value, "GitHub PR");
  return {
    number: Number(pull.number),
    html_url: httpUrlOf(pull.html_url),
    state: stringOf(pull.state),
    merged: pull.merged === true,
    merged_at: textOf(pull.merged_at),
    merged_by: githubUserOf(pull.merged_by),
    merge_commit_sha: textOf(pull.merge_commit_sha),
    head: githubBranchOf(pull.head),
    base: githubBranchOf(pull.base),
    body: textOf(pull.body),
    mergeable: pull.mergeable == null ? null : Boolean(pull.mergeable),
    mergeable_state: String(pull.mergeable_state),
  };
}

function githubRunOf(value: unknown): GitHubRun {
  const run: Json = objectOf(value, "GitHub run");
  return {
    id: Number(run.id),
    name: textOf(run.name),
    workflow_id: numberOf(run.workflow_id),
    status: textOf(run.status),
    conclusion: String(run.conclusion),
    html_url: httpUrlOf(run.html_url),
  };
}

function githubStepOf(value: unknown): GitHubStep {
  const step: Json = optionalObjectOf(value);
  return { name: textOf(step.name), conclusion: textOf(step.conclusion) };
}

function githubJobOf(value: unknown): GitHubJob {
  const job: Json = objectOf(value, "GitHub job");
  return {
    id: String(job.id),
    name: textOf(job.name),
    conclusion: String(job.conclusion),
    html_url: httpUrlOf(job.html_url),
    steps: arrayOf(job.steps).map(githubStepOf),
  };
}

function githubCommentOf(value: unknown): GitHubComment {
  const comment: Json = objectOf(value, "GitHub comment");
  return {
    id: String(comment.id),
    user: githubUserOf(comment.user),
    author_association: textOf(comment.author_association),
    body: stringOf(comment.body),
    created_at: textOf(comment.created_at),
    submitted_at: textOf(comment.submitted_at),
    html_url: httpUrlOf(comment.html_url),
    issue_url: stringOf(comment.issue_url),
    pull_request_url: stringOf(comment.pull_request_url),
    pull_request_review_id: String(comment.pull_request_review_id),
    path: textOf(comment.path),
    line: numberOf(comment.line),
    original_line: numberOf(comment.original_line),
    state: stringOf(comment.state),
  };
}

function requestStateOf(pull: GitHubPull): MergeRequestState {
  if (pull.merged || pull.merged_at !== null) return "merged";
  return pull.state === "closed" ? "closed" : "open";
}

function featureRequestOf(pull: GitHubPull): MergeRequest {
  return {
    provider: "github",
    number: pull.number,
    ref: prRef("github", pull.number),
    url: pull.html_url,
    state: requestStateOf(pull),
    branch: pull.head.ref ?? "",
    base: pull.base.ref ?? "",
    mergedBy: pull.merged_by.login,
    mergedAt: pull.merged_at,
    mergeCommit: pull.merge_commit_sha,
  };
}

function conflictOf(pull: GitHubPull): boolean | null {
  if (pull.mergeable_state === "dirty") return true;
  return pull.mergeable === null ? null : false;
}

function newestFailedRunPerWorkflow(runs: readonly GitHubRun[]): FailedRun[] {
  const newest: Map<number | string | null, GitHubRun> = new Map();
  for (const run of runs) {
    const workflow: number | string | null = run.workflow_id ?? run.name;
    if (GITHUB_FAILED_CONCLUSIONS.has(run.conclusion) && !newest.has(workflow)) {
      newest.set(workflow, run);
    }
  }
  return [...newest.values()].map((run) => ({
    id: run.id,
    name: run.name ?? "workflow",
    url: run.html_url,
  }));
}

function checksVerdict(
  runs: readonly GitHubRun[],
  failed: readonly FailedRun[],
): MergeRequestHealth["checks"] {
  const isOver: boolean = runs.length > 0 && runs.every((run) => run.status === "completed");
  if (!isOver) return null;
  if (failed.length > 0) return "failed";
  return runs.some((run) => run.conclusion === "success") ? "passed" : null;
}

function trailingNumber(url: string): number | null {
  const match: RegExpExecArray | null = /\/(\d+)$/.exec(url);
  return match ? Number(match[1]) : null;
}

function lineCommentBody(comment: GitHubComment): string {
  return withLineLocation(comment.path, comment.line ?? comment.original_line, comment.body);
}

interface CommentPlace {
  readonly id: string;
  readonly number: number;
  readonly target: "issue" | "pr";
  readonly review?: HostComment["review"];
}

function hostCommentOf(comment: GitHubComment, place: CommentPlace): HostComment {
  return {
    id: place.id,
    number: place.number,
    target: place.target,
    author: comment.user.login ?? "",
    authorId: comment.user.id,
    association: comment.author_association,
    body: comment.body,
    createdAt: comment.created_at ?? comment.submitted_at ?? "",
    review: place.review ?? null,
    url: comment.html_url,
  };
}

export interface GitHubHostSettings {
  readonly baseUrl: string;
  readonly projectPath: string;
  readonly token: string;
  readonly fetchFn?: typeof fetch;
}

function isGitHubCloud(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname.toLowerCase() === "github.com";
  } catch {
    return false;
  }
}

function githubApi(baseUrl: string, token: string, fetchFn: typeof fetch): HostApi {
  const trimmed: string = stripTrailingSlash(baseUrl);
  return new HostApi({
    name: "GitHub",
    baseUrl: isGitHubCloud(trimmed) ? "https://api.github.com" : `${trimmed}/api/v3`,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    token,
    fetchFn,
  });
}

export async function githubAccount(
  baseUrl: string,
  token: string,
  fetchFn: typeof fetch,
): Promise<string> {
  const user: Json = await githubApi(baseUrl, token, fetchFn).object("/user", "GitHub user");
  const { login } = githubUserOf(user);
  if (!login) throw new GitHostError("GitHub did not return a login");
  return login;
}

interface ActionsRuns {
  readonly runs: readonly GitHubRun[];
  readonly unread: string;
}

interface ReviewReading {
  readonly comments: readonly HostComment[];
  readonly askingReviewIds: ReadonlySet<string>;
}

export class GitHubHost implements GitHost {
  readonly provider: GitProvider = "github";
  private readonly api: HostApi;
  private readonly owner: string;
  private readonly repository: string;
  private readonly justRead: JustReadRequests = new JustReadRequests();

  constructor({ baseUrl, projectPath, token, fetchFn = fetch }: GitHubHostSettings) {
    this.api = githubApi(baseUrl, token, fetchFn);
    const parts: string[] = projectPath.split("/").map((part) => encodeURIComponent(part));
    this.owner = parts[0] ?? "";
    this.repository = `/repos/${parts.join("/")}`;
  }

  async findOpenMergeRequest(branch: string, base: string): Promise<MergeRequest | null> {
    const query: URLSearchParams = new URLSearchParams({
      state: "open",
      head: `${this.owner}:${branch}`,
      base,
    });
    const data: unknown = await this.api.request(`${this.repository}/pulls?${query}`);
    const [first] = arrayOf(data);
    return first === undefined ? null : featureRequestOf(githubPullOf(first));
  }

  async openMergeRequest(input: NewMergeRequest): Promise<MergeRequest> {
    const data: unknown = await this.api.write("POST", `${this.repository}/pulls`, {
      title: input.title,
      head: input.branch,
      base: input.base,
      body: input.body,
      draft: input.draft ?? false,
    });
    const request: MergeRequest = featureRequestOf(githubPullOf(data));
    if (input.labels && input.labels.length > 0) {
      await this.addLabelsIfAllowed(request.number, input.labels);
    }
    return request;
  }

  async mergeRequest(number: number): Promise<MergeRequest> {
    const data: unknown = await this.api.request(this.pullPath(number));
    this.justRead.keep(number, data);
    return featureRequestOf(githubPullOf(data));
  }

  async description(number: number): Promise<string> {
    return githubPullOf(await this.api.request(this.pullPath(number))).body ?? "";
  }

  async setDescription(number: number, text: string): Promise<void> {
    await this.api.write("PATCH", this.pullPath(number), { body: text });
  }

  async health(number: number): Promise<MergeRequestHealth> {
    const pull: GitHubPull = githubPullOf(
      await this.justRead.take(number, () => this.api.request(this.pullPath(number))),
    );
    const head: string = pull.head.sha ?? "";
    const conflict: boolean | null = conflictOf(pull);
    const { runs, unread } = await this.actionsRunsOf(head);
    const failed: FailedRun[] = newestFailedRunPerWorkflow(runs);
    const checks: MergeRequestHealth["checks"] = checksVerdict(runs, failed);
    return { head, checks, failed: checks === "failed" ? failed : [], conflict, unread };
  }

  async failedJobs(runs: readonly FailedRun[]): Promise<string> {
    const jobs: FailedJob[] = [];
    for (const { id } of runs) jobs.push(...(await this.failedJobsOfRun(id)));
    return this.api.jobReport(jobs);
  }

  async comments(since: string, requestNumbers: readonly number[]): Promise<HostComment[]> {
    const query: string = new URLSearchParams({
      since,
      sort: "created",
      direction: "asc",
      per_page: "100",
    }).toString();
    const conversation: HostComment[] = await this.conversationComments(query);
    const lines: GitHubComment[] = await this.commentList(
      `${this.repository}/pulls/comments?${query}`,
    );
    const reviews: ReviewReading = await this.reviewsSince(since, requestNumbers);
    return [...conversation, ...reviews.comments, ...loneLineComments(lines, reviews)].sort(
      (first, second) => Date.parse(first.createdAt) - Date.parse(second.createdAt),
    );
  }

  async canWrite(comment: HostComment): Promise<boolean> {
    if (!GITHUB_MEMBER_ASSOCIATIONS.has(comment.association ?? "")) return false;
    try {
      const granted: Json = await this.api.object(
        `${this.repository}/collaborators/${encodeURIComponent(comment.author)}/permission`,
        "GitHub permission",
      );
      return [granted.permission, granted.role_name].some((level) =>
        GITHUB_WRITE_LEVELS.has(String(level)),
      );
    } catch (error) {
      if (error instanceof GitHostError && error.status === 404) return false;
      throw error;
    }
  }

  async issue(number: number): Promise<HostIssue> {
    const issue: Json = await this.api.object(
      `${this.repository}/issues/${number}`,
      "GitHub issue",
    );
    return {
      title: stringOf(issue.title),
      body: stringOf(issue.body),
      url: httpUrlOf(issue.html_url),
    };
  }

  async comment(number: number, _target: "issue" | "pr", body: string): Promise<void> {
    await this.api.write("POST", `${this.repository}/issues/${number}/comments`, { body });
  }

  private pullPath(number: number): string {
    return `${this.repository}/pulls/${number}`;
  }

  private async addLabelsIfAllowed(number: number, labels: readonly string[]): Promise<void> {
    try {
      await this.api.write("POST", `${this.repository}/issues/${number}/labels`, {
        labels: [...labels],
      });
    } catch (error) {
      if (!(error instanceof GitHostError)) throw error;
    }
  }

  private async actionsRunsOf(head: string): Promise<ActionsRuns> {
    const query: URLSearchParams = new URLSearchParams({ head_sha: head, per_page: "100" });
    try {
      const listed: Json = await this.api.object(
        `${this.repository}/actions/runs?${query}`,
        "GitHub runs",
      );
      return { runs: arrayOf(listed.workflow_runs).map(githubRunOf), unread: "" };
    } catch (error) {
      if (!(error instanceof GitHostError) || (error.status !== 403 && error.status !== 404)) {
        throw error;
      }
      const unread: string = `the token may not read GitHub Actions (give it Actions: read): ${error.message}`;
      return { runs: [], unread };
    }
  }

  private async failedJobsOfRun(runId: number): Promise<FailedJob[]> {
    const listed: Json = await this.api.object(
      `${this.repository}/actions/runs/${runId}/jobs?filter=latest&per_page=100`,
      "GitHub jobs",
    );
    return arrayOf(listed.jobs)
      .map(githubJobOf)
      .filter((job) => GITHUB_FAILED_CONCLUSIONS.has(job.conclusion))
      .map((job) => ({
        name: job.name ?? "job",
        steps: job.steps
          .filter((step) => step.conclusion === "failure")
          .map((step) => `"${step.name ?? "a step"}"`),
        url: job.html_url,
        logPath: `${this.repository}/actions/jobs/${job.id}/logs`,
      }));
  }

  private async commentList(pathname: string): Promise<GitHubComment[]> {
    return (await this.api.list(pathname, "GitHub comments")).map(githubCommentOf);
  }

  private async conversationComments(query: string): Promise<HostComment[]> {
    const listed: GitHubComment[] = await this.commentList(
      `${this.repository}/issues/comments?${query}`,
    );
    return listed.flatMap((comment) => {
      const number: number | null = trailingNumber(comment.issue_url);
      if (number === null) return [];
      const target: "issue" | "pr" = comment.html_url.includes("/pull/") ? "pr" : "issue";
      return [hostCommentOf(comment, { id: `ic:${comment.id}`, number, target })];
    });
  }

  private async reviewsSince(
    since: string,
    requestNumbers: readonly number[],
  ): Promise<ReviewReading> {
    const comments: HostComment[] = [];
    const askingReviewIds: Set<string> = new Set();
    for (const number of requestNumbers) {
      const reviewsPath: string = `${this.pullPath(number)}/reviews`;
      for (const review of await this.commentList(`${reviewsPath}?per_page=100`)) {
        if (!(Date.parse(review.submitted_at ?? "") >= Date.parse(since))) continue;
        const asked: HostComment["review"] =
          review.state === "CHANGES_REQUESTED" ? "changes_requested" : null;
        const place: CommentPlace = {
          id: `rv:${review.id}`,
          number,
          target: "pr",
          review: asked,
        };
        const comment: HostComment = hostCommentOf(review, place);
        if (asked === null) {
          comments.push(comment);
          continue;
        }
        askingReviewIds.add(review.id);
        const own: GitHubComment[] = await this.commentList(
          `${reviewsPath}/${review.id}/comments?per_page=100`,
        );
        const body: string = [comment.body, ...own.map(lineCommentBody)]
          .filter((text) => text !== "")
          .join("\n");
        comments.push({ ...comment, body });
      }
    }
    return { comments, askingReviewIds };
  }
}

function loneLineComments(lines: readonly GitHubComment[], reviews: ReviewReading): HostComment[] {
  return lines.flatMap((line) => {
    const number: number | null = trailingNumber(line.pull_request_url);
    if (number === null || reviews.askingReviewIds.has(line.pull_request_review_id)) return [];
    const withPlace: GitHubComment = { ...line, body: lineCommentBody(line) };
    return [hostCommentOf(withPlace, { id: `rc:${line.id}`, number, target: "pr" })];
  });
}
