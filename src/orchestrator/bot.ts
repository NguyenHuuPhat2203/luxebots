/**
 * The repo bot: reads the comments of the repo's issues and of the requests to merge its features
 * opened, and acts on the ones a writer addressed to `@luxebots`. An issue starts a feature;
 * a review of the feature's own request starts a fix round. It acts as the account of the
 * owner's token, never merges, never closes and never pushes another branch: every gate of what
 * it starts is a human's.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { GitConfig, Resolved } from "../core/git_config.ts";
import type { HostComment } from "../integrations/git_host.ts";
import { PROVIDERS } from "../integrations/git_host.ts";
import { isAbort, Lock } from "../std/aio.ts";
import { errorText, pyDumps, readJson } from "../std/compat.ts";
import {
  type Event,
  EventKind,
  type Feature,
  type IssueRef,
  isOpen,
  newEvent,
  State,
} from "./state.ts";

/** The first line of everything the bot posts: it posts as the owner, so this is how it knows its own words. */
export const BOT_MARKER = "<!-- luxebots -->";

/** The visible start of every reply: it posts with the owner's name, so a reader tells it apart by this. */
export const BOT_SIGN = "**🤖 luxebots:**";

const MENTION = /(?<!\w)@luxebots(?![\w-])/i;
const MAX_TEXT = 4000;
const MAX_SEEN = 500;

/** What `<project>/bot.json` holds. */
interface BotFile {
  on: boolean;
  /** ISO: no comment older than this is acted on (the time it was turned on, then the last one handled) */
  since: string;
  /** ids of the comments handled: a host's `since` filters by the time of the last edit */
  seen: string[];
}

/**
 * A comment's words as a human sees them: HTML comments, `<details>` blocks, hidden elements,
 * hidden link references, tags and invisible or direction-changing characters are dropped,
 * and the rest is trimmed and cut. A stranger's text goes into a prompt only through this.
 */
export function cleanText(raw: string): string {
  let text = raw;
  for (let prev = ""; prev !== text; ) {
    prev = text;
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
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

/** What `RepoBot` works with. */
export interface BotDeps {
  /** the owner's git hosts; null: none here */
  git: GitConfig | null;
  /** `<project>/bot.json`; null: the project has no repo on this disk */
  file: string | null;
  /** the repo's remote on its connected host; null: none */
  resolve: () => Promise<Resolved | null>;
  features: () => Readonly<Feature>[];
  /** starts a feature from an issue -> its id */
  start: (request: string, issue: IssueRef) => Promise<string>;
  handle: (event: Event) => Promise<void>;
  notify: (feature_id: string, text: string) => Promise<void>;
  /** ms since the epoch; default: the clock */
  now?: () => number;
}

export class RepoBot {
  private readonly deps: BotDeps;
  private readonly now: () => number;
  private state: BotFile = { on: false, since: "", seen: [] };
  /** one look at a time */
  private readonly looking = new Lock();
  private lookedAt = 0;
  /** what was told of a failed look: each reason once */
  private readonly told = new Set<string>();
  /** the host's error is the bot's: it clears it when a look works */
  private erred = false;

  constructor(deps: BotDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    if (deps.file === null) return;
    try {
      this.state = readJson<BotFile>(deps.file, this.state);
    } catch {
      // a file that cannot be read leaves the bot off: turning it on writes it anew
    }
  }

  on(): boolean {
    return this.state.on;
  }

  /** Turning it on starts from now: no older comment is acted on. */
  async setOn(on: boolean): Promise<void> {
    if (on === this.state.on) return;
    this.state = on
      ? { on, since: new Date(this.now()).toISOString(), seen: [] }
      : { ...this.state, on };
    this.save();
  }

  private save(): void {
    const { file } = this.deps;
    if (file === null) return;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, pyDumps(this.state, 2), "utf-8");
  }

  /** The comment is handled for good (or is none of the bot's business). */
  private remember(c: HostComment): void {
    this.state.seen = [...this.state.seen, c.id].slice(-MAX_SEEN);
    if (Date.parse(c.created_at) > Date.parse(this.state.since)) this.state.since = c.created_at;
  }

  /**
   * Look at the comments since the last look and act on the ones addressed to the bot -> how
   * many were acted on. Not more often than the poll interval, unless `force`; nothing while
   * the bot or hosting is off.
   */
  async poll(opts: { force?: boolean; signal?: AbortSignal } = {}): Promise<number> {
    const { git } = this.deps;
    if (!git?.hostingOn() || !this.state.on) return 0;
    const { force = false, signal } = opts;
    return this.looking.run(async () => {
      if (signal?.aborted || !this.state.on) return 0;
      const now = this.now();
      if (!force && now - this.lookedAt < git.pollIntervalS() * 1000) return 0;
      this.lookedAt = now;
      const at = await this.deps.resolve();
      if (!at) return 0;
      try {
        const acted = await this.round(at, signal);
        if (this.erred) await git.setError(at.ref.provider, "");
        this.erred = false;
        this.told.clear();
        return acted;
      } catch (e) {
        if (isAbort(e)) throw e;
        const reason = at.scrub(errorText(e));
        this.erred = true;
        await git.setError(at.ref.provider, reason);
        await this.tell(reason);
        return 0;
      } finally {
        this.save();
      }
    }, signal);
  }

  /** A look that failed, said once for each reason in the features that wait for their merge. */
  private async tell(reason: string): Promise<void> {
    if (this.told.has(reason)) return;
    this.told.add(reason);
    for (const f of this.deps.features()) {
      if (f.state === State.WAITING_MERGE) {
        await this.deps.notify(f.id, `could not read the repo's comments for the bot: ${reason}`);
      }
    }
  }

  private async round(at: Resolved, signal?: AbortSignal): Promise<number> {
    const waiting = this.deps
      .features()
      .filter((f) => f.state === State.WAITING_MERGE && f.pr?.provider === at.ref.provider);
    const since = Date.parse(this.state.since);
    const found = await at.host.comments(
      this.state.since,
      waiting.flatMap((f) => (f.pr ? [f.pr.number] : [])),
    );
    const fresh = found.filter(
      (c) => !this.state.seen.includes(c.id) && Date.parse(c.created_at) >= since,
    );
    let acted = 0;
    /** request number -> the reviews and mentions of it, in one poll's order */
    const feedback = new Map<number, HostComment[]>();
    try {
      for (const c of fresh) {
        if (signal?.aborted) break;
        acted += await this.read(c, at, waiting, feedback);
      }
    } finally {
      // a comment that threw stays unseen and the cursor stays before it: the next look tries it again
      this.save();
    }
    for (const [number, items] of feedback) {
      const f = waiting.find((w) => w.pr?.number === number);
      if (f) acted += await this.fix(f, items, at);
    }
    return acted;
  }

  /** One comment -> 1 when it started a feature (or told that one is under way), else 0. A host error is thrown, the comment left unseen. */
  private async read(
    c: HostComment,
    at: Resolved,
    waiting: readonly Readonly<Feature>[],
    feedback: Map<number, HostComment[]>,
  ): Promise<number> {
    const text = cleanText(c.body);
    const mention = MENTION.test(text);
    const own = c.on === "pr" ? waiting.find((f) => f.pr?.number === c.number) : undefined;
    const addressed =
      c.on === "issue"
        ? mention
        : own !== undefined && (mention || c.review === "changes_requested");
    if (c.body.includes(BOT_MARKER) || !addressed || !(await at.host.canWrite(c))) {
      this.remember(c);
      return 0;
    }
    if (c.on === "pr") {
      this.remember(c);
      feedback.set(c.number, [...(feedback.get(c.number) ?? []), c]);
      return 0;
    }
    return this.startFrom(c, text, at);
  }

  private async startFrom(c: HostComment, text: string, at: Resolved): Promise<number> {
    const provider = at.ref.provider;
    const running = this.deps
      .features()
      .find((f) => isOpen(f) && f.issue?.provider === provider && f.issue.number === c.number);
    if (running) {
      this.remember(c);
      await this.say(
        at,
        c.number,
        "issue",
        `Feature \`${running.id}\` is already working on this issue.`,
        running.id,
      );
      return 0;
    }
    const issue = await at.host.issue(c.number);
    this.remember(c);
    const request =
      `Issue #${c.number}: ${cleanText(issue.title).replace(/\s+/g, " ")}\n\n${cleanText(issue.body)}` +
      `\n\n${c.author} asked: ${text}`;
    let fid: string;
    try {
      fid = await this.deps.start(request, { provider, number: c.number, url: issue.url });
    } catch (e) {
      const why = at.scrub(errorText(e));
      await this.say(at, c.number, "issue", `Could not start a feature: ${why}`, null);
      return 0;
    }
    const noun = PROVIDERS[provider].request;
    await this.say(
      at,
      c.number,
      "issue",
      `On it: feature \`${fid}\`. Its gates wait for a human in luxebots; the ${noun} will say \`Closes #${c.number}\`.`,
      fid,
    );
    return 1;
  }

  /** The reviews of a feature's request, as one fix round -> 1 when it started. */
  private async fix(f: Readonly<Feature>, items: HostComment[], at: Resolved): Promise<number> {
    const author = [...new Set(items.map((c) => c.author))].join(", ");
    const text = items
      .map((c) => {
        const said = cleanText(c.body) || "changes requested";
        return `@${c.author}${c.review ? " (changes requested)" : ""}: ${said}\n(${c.url})`;
      })
      .join("\n\n");
    const was = f.fix_round;
    try {
      await this.deps.handle(
        newEvent(f.id, EventKind.PR_FEEDBACK, { author, text, url: items[0].url }),
      );
    } catch (e) {
      await this.deps.notify(
        f.id,
        `the bot could not start a fix round: ${at.scrub(errorText(e))}`,
      );
      return 0;
    }
    // the round is counted when the event is stepped; the planner it starts may have moved on already
    const now = this.deps.features().find((x) => x.id === f.id);
    if (now === undefined || now.fix_round <= was || f.pr === null) return 0;
    await this.say(
      at,
      f.pr.number,
      "pr",
      `Fix round ${now.fix_round} started for this review; its gates wait for a human in luxebots.`,
      f.id,
    );
    return 1;
  }

  /** After the push of a fix round: the request says so. */
  async pushed(f: Readonly<Feature>): Promise<void> {
    if (!this.state.on || f.fix_round === 0 || f.pr === null || f.git === null) return;
    const at = await this.deps.resolve();
    if (!at) return;
    await this.say(
      at,
      f.pr.number,
      "pr",
      `Pushed fix round ${f.fix_round} to \`${f.git.branch}\`.`,
      f.id,
    );
  }

  /** A reply as the owner, marked and signed; one that fails is told in the feature (when there is one) and not tried again. */
  private async say(
    at: Resolved,
    number: number,
    on: "issue" | "pr",
    text: string,
    fid: string | null,
  ): Promise<void> {
    try {
      await at.host.comment(number, on, `${BOT_MARKER}\n${BOT_SIGN} ${text}`);
    } catch (e) {
      if (isAbort(e)) throw e;
      const why = `the bot could not reply on ${on === "pr" ? "the request" : `issue #${number}`}: ${at.scrub(errorText(e))}`;
      if (fid !== null) await this.deps.notify(fid, why);
      else await this.tell(why);
    }
  }
}
