import type { GitProvider, MergeRequest } from "../core/wire.ts";
import {
  type ConnectedHosts,
  type FailedRun,
  type GitHost,
  GitHostError,
  type HostComment,
  type HostIssue,
  type MergeRequestHealth,
  type NewMergeRequest,
  PROVIDER_FACTS,
  prRef,
  stripTrailingSlash,
} from "./git_contract.ts";

interface FakeGitHostOptions {
  readonly baseUrl?: string;
  readonly projectPath?: string;
  readonly user?: string;
  readonly gitUrl?: string;
}

interface Reply {
  readonly number: number;
  readonly target: "issue" | "pr";
  readonly body: string;
}

interface MergeFacts {
  readonly mergedBy?: string;
  readonly mergeCommit?: string;
  readonly mergedAt?: string;
}

export class FakeGitHost implements GitHost {
  readonly provider: GitProvider;
  private readonly baseUrl: string;
  private readonly projectPath: string;
  private readonly user: string;
  private readonly gitUrl: string;
  private nextNumber: number = 1;
  private readonly requests: Map<number, MergeRequest> = new Map();
  private readonly failures: Error[] = [];
  createCalls: number = 0;
  readonly created: NewMergeRequest[] = [];
  private readonly heldComments: HostComment[] = [];
  private readonly writers: Set<string> = new Set();
  private readonly issues: Map<number, HostIssue> = new Map();
  readonly replies: Reply[] = [];
  private readonly healths: Map<number, MergeRequestHealth> = new Map();
  readonly texts: Map<number, string> = new Map();
  commentCalls: number = 0;
  lastRequestNumbers: number[] = [];

  constructor(provider: GitProvider = "gitlab", options: FakeGitHostOptions = {}) {
    this.provider = provider;
    this.baseUrl = stripTrailingSlash(options.baseUrl ?? PROVIDER_FACTS[provider].url);
    this.projectPath = options.projectPath ?? "acme/app";
    this.user = options.user ?? "tester";
    this.gitUrl = options.gitUrl ?? `${this.baseUrl}/${this.projectPath}.git`;
  }

  hosts(): ConnectedHosts {
    return {
      account: async (): Promise<string> => {
        this.maybeFail();
        return this.user;
      },
      host: (): GitHost => this,
      gitUrl: (): string => this.gitUrl,
    };
  }

  failNext(error: Error): void {
    this.failures.push(error);
  }

  private maybeFail(): void {
    const error: Error | undefined = this.failures.shift();
    if (error) throw error;
  }

  async findOpenMergeRequest(branch: string, base: string): Promise<MergeRequest | null> {
    this.maybeFail();
    for (const request of this.requests.values()) {
      if (request.state === "open" && request.branch === branch && request.base === base) {
        return { ...request };
      }
    }
    return null;
  }

  async openMergeRequest(input: NewMergeRequest): Promise<MergeRequest> {
    this.maybeFail();
    this.createCalls++;
    this.created.push(input);
    const number: number = this.nextNumber++;
    const page: string = PROVIDER_FACTS[this.provider].page;
    const request: MergeRequest = {
      provider: this.provider,
      number,
      ref: prRef(this.provider, number),
      url: `${this.baseUrl}/${this.projectPath}/${page}/${number}`,
      state: "open",
      branch: input.branch,
      base: input.base,
      mergedBy: null,
      mergedAt: null,
      mergeCommit: null,
    };
    this.requests.set(number, request);
    this.texts.set(number, input.body);
    return { ...request };
  }

  async description(number: number): Promise<string> {
    return this.texts.get(number) ?? "";
  }

  async setDescription(number: number, text: string): Promise<void> {
    this.texts.set(number, text);
  }

  async mergeRequest(number: number): Promise<MergeRequest> {
    this.maybeFail();
    const request: MergeRequest | undefined = this.requests.get(number);
    if (!request) throw new GitHostError(`PR #${number} not found`, 404);
    return { ...request };
  }

  setHealth(number: number, changes: Partial<MergeRequestHealth>): void {
    this.healths.set(number, healthWith(changes));
  }

  async health(number: number): Promise<MergeRequestHealth> {
    const health: MergeRequestHealth = this.healths.get(number) ?? healthWith({});
    this.healths.set(number, health);
    return health;
  }

  async failedJobs(runs: readonly FailedRun[]): Promise<string> {
    return runs.map((run) => `Job "${run.name}" failed. The end of its log:\nboom`).join("\n\n");
  }

  addComment(
    comment: Partial<HostComment> & { number: number; body: string; createdAt: string },
  ): void {
    this.heldComments.push({
      id: `ic:${this.heldComments.length + 1}`,
      target: "issue",
      author: "alice",
      authorId: 1,
      association: "OWNER",
      review: null,
      url: `${this.baseUrl}/${this.projectPath}/comment/${this.heldComments.length + 1}`,
      ...comment,
    });
  }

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

  async comments(since: string, requestNumbers: readonly number[]): Promise<HostComment[]> {
    this.maybeFail();
    this.commentCalls++;
    this.lastRequestNumbers = [...requestNumbers];
    return this.heldComments
      .filter((comment) => Date.parse(comment.createdAt) >= Date.parse(since))
      .sort((first, second) => Date.parse(first.createdAt) - Date.parse(second.createdAt));
  }

  async canWrite(comment: HostComment): Promise<boolean> {
    this.maybeFail();
    return this.writers.has(comment.author);
  }

  async issue(number: number): Promise<HostIssue> {
    this.maybeFail();
    const issue: HostIssue | undefined = this.issues.get(number);
    if (!issue) throw new GitHostError(`issue #${number} not found`, 404);
    return issue;
  }

  async comment(number: number, target: "issue" | "pr", body: string): Promise<void> {
    this.maybeFail();
    this.replies.push({ number, target: target, body });
  }

  markMerged(number: number, merge: MergeFacts = {}): void {
    const {
      mergedBy = "owner",
      mergeCommit = "deadbeef",
      mergedAt = "2026-12-03T12:00:00Z",
    } = merge;
    this.change(number, { state: "merged", mergedBy, mergedAt, mergeCommit });
  }

  markClosed(number: number): void {
    this.change(number, { state: "closed" });
  }

  private change(number: number, changes: Partial<MergeRequest>): void {
    const request: MergeRequest | undefined = this.requests.get(number);
    if (!request) throw new Error(`no PR ${number}`);
    this.requests.set(number, { ...request, ...changes });
  }
}

function healthWith(changes: Partial<MergeRequestHealth>): MergeRequestHealth {
  return { head: "c0ffee", checks: null, failed: [], conflict: false, unread: "", ...changes };
}
