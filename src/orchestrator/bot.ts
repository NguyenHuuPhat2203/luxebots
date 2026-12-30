import type { GitConfig, Resolved } from "../core/git_config.ts";
import type { HostComment } from "../integrations/git_contract.ts";
import { PROVIDERS } from "../integrations/git_host.ts";
import { isAbort, Lock } from "../std/aio.ts";
import { errorText } from "../std/errors.ts";
import { readJson, writeJson } from "../std/files.ts";
import {
  EventKind,
  type Feature,
  type FeatureEvent,
  type IssueRef,
  isOpen,
  newEvent,
  State,
} from "./state.ts";

export const BOT_MARKER = "<!-- luxebots -->";

export const BOT_SIGN = "**luxebots:**";

const MENTION = /(?<!\w)@luxebots(?![\w-])/i;
const MAX_TEXT_CHARS = 4000;
const MAX_SEEN_COMMENTS = 500;
const MS_PER_SECOND = 1000;

interface BotState {
  on: boolean;
  since: string;
  seen: string[];
}

type CommentSubject = "issue" | "pr";

interface Reply {
  number: number;
  subject: CommentSubject;
  text: string;
  featureId: string | null;
}

interface Round {
  connection: Resolved;
  waiting: readonly Readonly<Feature>[];
  feedback: Map<number, HostComment[]>;
}

function isBotState(value: unknown): value is BotState {
  if (typeof value !== "object" || value === null) return false;
  if (!("on" in value) || !("since" in value) || !("seen" in value)) return false;
  return (
    typeof value.on === "boolean" &&
    typeof value.since === "string" &&
    Array.isArray(value.seen) &&
    value.seen.every((id) => typeof id === "string")
  );
}

function offBot(): BotState {
  return { on: false, since: "", seen: [] };
}

function storedState(file: string): BotState {
  try {
    const stored: unknown = readJson<unknown>(file, offBot());
    if (isBotState(stored)) return stored;
    process.stderr.write(`repo bot is off: ${file} does not hold its state\n`);
  } catch (error) {
    process.stderr.write(`repo bot is off: ${errorText(error)}\n`);
  }
  return offBot();
}

export function cleanText(raw: string): string {
  let text = raw;
  for (let previous = ""; previous !== text; ) {
    previous = text;
    text = text
      .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
      .replace(/<details\b[\s\S]*?(?:<\/details>|$)/gi, "")
      .replace(
        /<(\w+)\b[^>]*\b(?:hidden|style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0)[^"']*["'])[^>]*>[\s\S]*?<\/\1>/gi,
        "",
      )
      .replace(/^[ \t]*\[[^\]\n]*\]:[ \t]*(?:#|<>)[ \t]*[("'].*$/gm, "")
      .replace(/<\/?[a-z][^>]*>/gi, "");
  }
  text = text.replace(
    /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu,
    "",
  );
  text = text.trim();
  return text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}…` : text;
}

function reviewText(reviews: readonly HostComment[]): string {
  return reviews
    .map((comment) => {
      const said = cleanText(comment.body) || "changes requested";
      const verdict = comment.review ? " (changes requested)" : "";
      return `@${comment.author}${verdict}: ${said}\n(${comment.url})`;
    })
    .join("\n\n");
}

export interface RepoBotDependencies {
  git: GitConfig | null;
  file: string | null;
  resolve: () => Promise<Resolved | null>;
  feature: (featureId: string) => Readonly<Feature>;
  features: () => Readonly<Feature>[];
  start: (request: string, issue: IssueRef) => Promise<string>;
  handle: (event: FeatureEvent) => Promise<void>;
  notify: (featureId: string, text: string) => Promise<void>;
  now?: () => number;
}

export class RepoBot {
  private readonly dependencies: RepoBotDependencies;
  private readonly now: () => number;
  private state: BotState;
  private readonly looking: Lock = new Lock();
  private lookedAtMs: number = 0;
  private readonly told = new Set<string>();
  private hasReportedError: boolean = false;

  constructor(dependencies: RepoBotDependencies) {
    this.dependencies = dependencies;
    this.now = dependencies.now ?? Date.now;
    this.state = dependencies.file === null ? offBot() : storedState(dependencies.file);
  }

  isOn(): boolean {
    return this.state.on;
  }

  async setOn(isOn: boolean): Promise<void> {
    if (isOn === this.state.on) return;
    this.state = isOn
      ? { on: isOn, since: new Date(this.now()).toISOString(), seen: [] }
      : { ...this.state, on: isOn };
    this.save();
  }

  private save(): void {
    const { file } = this.dependencies;
    if (file !== null) writeJson(file, this.state);
  }

  private remember(comment: HostComment): void {
    this.state.seen = [...this.state.seen, comment.id].slice(-MAX_SEEN_COMMENTS);
    if (Date.parse(comment.createdAt) > Date.parse(this.state.since)) {
      this.state.since = comment.createdAt;
    }
  }

  async poll(options: { force?: boolean; signal?: AbortSignal } = {}): Promise<number> {
    const { git } = this.dependencies;
    if (!git?.hostingOn() || !this.state.on) return 0;
    const { force = false, signal } = options;
    return this.looking.run(async () => {
      if (signal?.aborted || !this.state.on) return 0;
      const now = this.now();
      if (!force && now - this.lookedAtMs < git.pollIntervalS() * MS_PER_SECOND) return 0;
      this.lookedAtMs = now;
      const connection = await this.dependencies.resolve();
      return connection ? this.look(git, connection, signal) : 0;
    }, signal);
  }

  private async look(git: GitConfig, connection: Resolved, signal?: AbortSignal): Promise<number> {
    try {
      const acted = await this.round(connection, signal);
      if (this.hasReportedError) await git.setError(connection.ref.provider, "");
      this.hasReportedError = false;
      this.told.clear();
      return acted;
    } catch (error) {
      if (isAbort(error)) throw error;
      const reason = connection.scrub(errorText(error));
      this.hasReportedError = true;
      await git.setError(connection.ref.provider, reason);
      await this.tellWaiting(reason);
      return 0;
    } finally {
      this.save();
    }
  }

  private async tellWaiting(reason: string): Promise<void> {
    if (this.told.has(reason)) return;
    this.told.add(reason);
    for (const feature of this.dependencies.features()) {
      if (feature.state === State.WAITING_MERGE) {
        await this.dependencies.notify(
          feature.id,
          `could not read the repo's comments for the bot: ${reason}`,
        );
      }
    }
  }

  private async freshComments(
    connection: Resolved,
    waiting: readonly Readonly<Feature>[],
  ): Promise<HostComment[]> {
    const sinceMs = Date.parse(this.state.since);
    const found = await connection.host.comments(
      this.state.since,
      waiting.flatMap((feature) => (feature.mergeRequest ? [feature.mergeRequest.number] : [])),
    );
    const seen = new Set(this.state.seen);
    return found.filter(
      (comment) => !seen.has(comment.id) && Date.parse(comment.createdAt) >= sinceMs,
    );
  }

  private async round(connection: Resolved, signal?: AbortSignal): Promise<number> {
    const waiting = this.dependencies
      .features()
      .filter(
        (feature) =>
          feature.state === State.WAITING_MERGE &&
          feature.mergeRequest?.provider === connection.ref.provider,
      );
    const fresh = await this.freshComments(connection, waiting);
    const round: Round = { connection, waiting, feedback: new Map() };
    let acted = 0;
    try {
      for (const comment of fresh) {
        if (signal?.aborted) break;
        acted += await this.triage(comment, round);
      }
    } finally {
      this.save();
    }
    for (const [number, reviews] of round.feedback) {
      const feature = waiting.find((candidate) => candidate.mergeRequest?.number === number);
      if (feature) acted += await this.startFixRound(feature, reviews, connection);
    }
    return acted;
  }

  private isAddressed(
    comment: HostComment,
    text: string,
    waiting: readonly Readonly<Feature>[],
  ): boolean {
    const isMentioned = MENTION.test(text);
    if (comment.target === "issue") return isMentioned;
    const isOfOurRequest =
      comment.target === "pr" &&
      waiting.some((feature) => feature.mergeRequest?.number === comment.number);
    return isOfOurRequest && (isMentioned || comment.review === "changes_requested");
  }

  private async triage(comment: HostComment, round: Round): Promise<number> {
    const text = cleanText(comment.body);
    const isForBot =
      !comment.body.includes(BOT_MARKER) &&
      this.isAddressed(comment, text, round.waiting) &&
      (await round.connection.host.canWrite(comment));
    if (!isForBot) {
      this.remember(comment);
      return 0;
    }
    if (comment.target === "pr") {
      this.remember(comment);
      round.feedback.set(comment.number, [...(round.feedback.get(comment.number) ?? []), comment]);
      return 0;
    }
    return this.startFrom(comment, text, round.connection);
  }

  private async replyAlreadyWorking(comment: HostComment, connection: Resolved): Promise<boolean> {
    const provider = connection.ref.provider;
    const running = this.dependencies
      .features()
      .find(
        (feature) =>
          isOpen(feature) &&
          feature.issue?.provider === provider &&
          feature.issue.number === comment.number,
      );
    if (!running) return false;
    this.remember(comment);
    await this.reply(connection, {
      number: comment.number,
      subject: "issue",
      text: `Feature \`${running.id}\` is already working on this issue.`,
      featureId: running.id,
    });
    return true;
  }

  private async startFrom(
    comment: HostComment,
    text: string,
    connection: Resolved,
  ): Promise<number> {
    if (await this.replyAlreadyWorking(comment, connection)) return 0;
    const provider = connection.ref.provider;
    const issue = await connection.host.issue(comment.number);
    this.remember(comment);
    const request =
      `Issue #${comment.number}: ${cleanText(issue.title).replace(/\s+/g, " ")}\n\n${cleanText(issue.body)}` +
      `\n\n${comment.author} asked: ${text}`;
    const answer = { number: comment.number, subject: "issue" as const };
    let featureId: string;
    try {
      const reference = { provider, number: comment.number, url: issue.url };
      featureId = await this.dependencies.start(request, reference);
    } catch (error) {
      const why = `Could not start a feature: ${connection.scrub(errorText(error))}`;
      await this.reply(connection, { ...answer, text: why, featureId: null });
      return 0;
    }
    const noun = PROVIDERS[provider].request;
    const started = `On it: feature \`${featureId}\`. Its gates wait for a human in luxebots; the ${noun} will say \`Closes #${comment.number}\`.`;
    await this.reply(connection, { ...answer, text: started, featureId });
    return 1;
  }

  private async startFixRound(
    feature: Readonly<Feature>,
    reviews: HostComment[],
    connection: Resolved,
  ): Promise<number> {
    const author = [...new Set(reviews.map((comment) => comment.author))].join(", ");
    const roundBefore = feature.fixRound;
    try {
      const payload = { author, text: reviewText(reviews), url: reviews[0].url };
      await this.dependencies.handle(newEvent(feature.id, EventKind.PR_FEEDBACK, payload));
    } catch (error) {
      await this.dependencies.notify(
        feature.id,
        `the bot could not start a fix round: ${connection.scrub(errorText(error))}`,
      );
      return 0;
    }
    const current = this.dependencies.feature(feature.id);
    if (current.fixRound <= roundBefore || feature.mergeRequest === null) return 0;
    await this.reply(connection, {
      number: feature.mergeRequest.number,
      subject: "pr",
      text: `Fix round ${current.fixRound} started for this review; its gates wait for a human in luxebots.`,
      featureId: feature.id,
    });
    return 1;
  }

  async pushed(feature: Readonly<Feature>): Promise<void> {
    if (
      !this.state.on ||
      feature.fixRound === 0 ||
      feature.mergeRequest === null ||
      feature.git === null
    ) {
      return;
    }
    const connection = await this.dependencies.resolve();
    if (!connection) return;
    await this.reply(connection, {
      number: feature.mergeRequest.number,
      subject: "pr",
      text: `Pushed fix round ${feature.fixRound} to \`${feature.git.branch}\`.`,
      featureId: feature.id,
    });
  }

  private async reply(connection: Resolved, reply: Reply): Promise<void> {
    const { number, subject, text, featureId } = reply;
    try {
      await connection.host.comment(number, subject, `${BOT_MARKER}\n${BOT_SIGN} ${text}`);
    } catch (error) {
      if (isAbort(error)) throw error;
      const target = subject === "pr" ? "the request" : `issue #${number}`;
      const why = `the bot could not reply on ${target}: ${connection.scrub(errorText(error))}`;
      if (featureId !== null) await this.dependencies.notify(featureId, why);
      else await this.tellWaiting(why);
    }
  }
}
