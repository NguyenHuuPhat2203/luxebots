import type { GitProvider, MergeRequest } from "../core/wire.ts";

export interface RemoteRef {
  readonly provider: GitProvider;
  readonly baseUrl: string;
  readonly projectPath: string;
}

export interface NewMergeRequest {
  readonly branch: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
  readonly draft?: boolean;
  readonly labels?: readonly string[];
}

export interface PushAuth {
  readonly provider: GitProvider;
  readonly baseUrl: string;
  readonly token: string;
}

const TOO_MANY_REQUESTS_STATUS = 429;
const FIRST_SERVER_ERROR_STATUS = 500;

export class GitHostError extends Error {
  override name: string = "GitHostError";
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }

  get transient(): boolean {
    return (
      this.status === TOO_MANY_REQUESTS_STATUS ||
      (this.status !== null && this.status >= FIRST_SERVER_ERROR_STATUS)
    );
  }
}

export class HostDownError extends GitHostError {
  override name: string = "HostDownError";

  override get transient(): boolean {
    return true;
  }
}

export interface FailedRun {
  readonly id: number;
  readonly name: string;
  readonly url: string;
}

export interface MergeRequestHealth {
  readonly head: string;
  readonly checks: "passed" | "failed" | null;
  readonly failed: readonly FailedRun[];
  readonly conflict: boolean | null;
  readonly unread: string;
}

export interface MergeRequests {
  findOpenMergeRequest(branch: string, base: string): Promise<MergeRequest | null>;
  openMergeRequest(input: NewMergeRequest): Promise<MergeRequest>;
  mergeRequest(number: number): Promise<MergeRequest>;
  description(number: number): Promise<string>;
  setDescription(number: number, text: string): Promise<void>;
  health(number: number): Promise<MergeRequestHealth>;
  failedJobs(runs: readonly FailedRun[]): Promise<string>;
}

export interface ProjectConversation {
  comments(since: string, requestNumbers: readonly number[]): Promise<HostComment[]>;
  canWrite(comment: HostComment): Promise<boolean>;
  issue(number: number): Promise<HostIssue>;
  comment(number: number, target: "issue" | "pr", body: string): Promise<void>;
}

export interface GitHost extends MergeRequests, ProjectConversation {
  readonly provider: GitProvider;
}

export interface HostComment {
  readonly id: string;
  readonly number: number;
  readonly target: "issue" | "pr";
  readonly author: string;
  readonly authorId: number | null;
  readonly association: string | null;
  readonly body: string;
  readonly createdAt: string;
  readonly review: "changes_requested" | null;
  readonly url: string;
}

export interface HostIssue {
  readonly title: string;
  readonly body: string;
  readonly url: string;
}

export interface ConnectedHosts {
  account(provider: GitProvider, baseUrl: string, token: string): Promise<string>;
  host(remote: RemoteRef, token: string): GitHost;
  gitUrl(remote: RemoteRef): string;
}

export interface ProviderFacts {
  readonly url: string;
  readonly pushUser: string;
  readonly request: string;
  readonly mark: string;
  readonly page: string;
}

export const PROVIDER_FACTS: Readonly<Record<GitProvider, ProviderFacts>> = {
  gitlab: {
    url: "https://gitlab.com",
    pushUser: "oauth2",
    request: "MR",
    mark: "!",
    page: "-/merge_requests",
  },
  github: {
    url: "https://github.com",
    pushUser: "x-access-token",
    request: "PR",
    mark: "#",
    page: "pull",
  },
};

export const PROVIDER_NAMES: GitProvider[] = Object.keys(PROVIDER_FACTS) as GitProvider[];

export const isProvider = (word: string | undefined): word is GitProvider =>
  word !== undefined && Object.hasOwn(PROVIDER_FACTS, word);

export const prRef = (provider: GitProvider, number: number): string =>
  `${PROVIDER_FACTS[provider].mark}${number}`;

export const prLabel = (provider: GitProvider, number: number): string =>
  `${PROVIDER_FACTS[provider].request} ${prRef(provider, number)}`;

export function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

const REDACTED = "[redacted]";

export function scrubToken(text: string, token: string): string {
  if (!token) return text;
  const basicHeaders: string[] = PROVIDER_NAMES.map((provider) =>
    Buffer.from(`${PROVIDER_FACTS[provider].pushUser}:${token}`, "utf-8").toString("base64"),
  );
  return [token, encodeURIComponent(token), ...basicHeaders].reduce(
    (scrubbed, secret) => scrubbed.replaceAll(secret, REDACTED),
    text,
  );
}
