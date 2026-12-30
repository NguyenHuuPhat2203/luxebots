/**
 * Context windows = provider sessions, one per (channel, who) of the `SessionStore`. A channel
 * is a feature's id or a lobby chat's. Nothing here touches feature state or cost. A chat can be
 * forked from an earlier message of its human: a new chat with a copy of the log before it, whose
 * developer continues a copy of the session as it stood there (`Rewinds`).
 */
import { randomBytes } from "node:crypto";
import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import { newBrainRequest } from "../core/domain.ts";
import { chatSource, type UiLog } from "../core/uilog.ts";
import type { ForkBody } from "../core/wire.ts";
import type { Humans } from "../orchestrator/ports.ts";
import { isAbort } from "../std/aio.ts";
import type { Background } from "../std/background.ts";
import { decimals, errorText } from "../std/compat.ts";
import type { Approvals } from "./approvals.ts";
import type { Rewinds } from "./rewinds.ts";

/** A fork that cannot be made: the message says why, as the human reads it. */
export class ForkRefused extends Error {
  override name = "ForkRefused";
}

export class Context {
  private readonly sessions: SessionStore;
  private readonly log: UiLog;
  private readonly brain: Brain;
  private readonly human: Humans;
  private readonly background: Background;
  private readonly where: (channel: string) => string;
  private readonly approvals: Approvals | null;
  private readonly rewinds: Rewinds | null;

  /**
   * `approvals`: the tool calls a chat approved for itself are forgotten with its session (`new`).
   * `where`: the folder a channel's sessions are bound to.
   * `rewinds`: where the developers stood before each message, forgotten with the chat's context
   * (null: no chat can be forked).
   */
  constructor(
    sessions: SessionStore,
    log: UiLog,
    brain: Brain,
    human: Humans,
    background: Background,
    where: (channel: string) => string = () => process.cwd(),
    approvals: Approvals | null = null,
    rewinds: Rewinds | null = null,
  ) {
    this.sessions = sessions;
    this.log = log;
    this.brain = brain;
    this.human = human;
    this.background = background;
    this.where = where;
    this.approvals = approvals;
    this.rewinds = rewinds;
  }

  /** Everyone with a session in the channel starts a fresh conversation next turn; history stays. */
  new(channel: string): string[] {
    this.approvals?.forget(channel);
    this.rewinds?.unfork(channel); // a fork's developer starts clean too
    return this.sessions.clearAll(channel);
  }

  /** Forget history (what humans saw: the channel's UI log) and context; state and cost stay. */
  clear(channel: string): string[] {
    this.log.clear(channel);
    this.rewinds?.drop(channel);
    return this.new(channel);
  }

  /**
   * A new chat forked from the human's message at log row `row` of `chat`: its log is a copy of
   * the chat's lines before that message, and its developer continues a copy of the session as it
   * stood there (the copy is made at its first run). The chat is not changed, and nothing of the
   * work tree comes along. `text` of the answer is the message, for the new chat's composer.
   * Refused (`ForkRefused`) when the chat is not a web or terminal one, the row is no message of
   * its owner's, no point was kept for it (a line of an older build, a turn that never ran), or the
   * developer's session is another provider's.
   */
  fork(chat: string, row: number): ForkBody {
    const source = chatSource(chat, []);
    if (this.rewinds === null || (source !== "web" && source !== "tui")) {
      throw new ForkRefused("only a web or terminal chat can be forked");
    }
    const said = this.log.at(chat, row);
    if (said === null || said.type !== "human") {
      throw new ForkRefused("that is not a message of yours in this chat");
    }
    const point = said.client ? this.rewinds.point(chat, said.client) : null;
    if (point === null) {
      throw new ForkRefused(
        "this message cannot be forked: it was sent before forks were kept, or no developer turn ran for it",
      );
    }
    if (point.session !== null && point.at === null) {
      throw new ForkRefused(
        "this chat's developer ran on another provider: only a Claude Code session can be forked",
      );
    }
    const channel = `${source}:${randomBytes(4).toString("hex")}`;
    const kept = this.log.fork(chat, channel, row);
    this.rewinds.inherit(
      chat,
      channel,
      kept.flatMap((m) => (m.type === "human" && m.client ? [m.client] : [])),
    );
    if (point.session !== null) {
      this.rewinds.fork(channel, point.who, { session: point.session, at: point.at });
    }
    return { channel, text: said.text };
  }

  /** Ask each open session to compress its window (Claude Code `/compact`). */
  compact(channel: string): string[] {
    const open = this.sessions.open(channel);
    for (const who of open) this.background.spawn(() => this.compactOne(channel, who));
    return open;
  }

  private async compactOne(channel: string, role: string): Promise<void> {
    const req = newBrainRequest({
      systemPrompt: "",
      instruction: "/compact",
      cwd: this.where(channel),
      maxCalls: 1,
      sessionId: this.sessions.get(channel, role),
    });
    try {
      const result = await this.brain.run(req);
      this.sessions.set(channel, role, result.sessionId);
      await this.human.notify(
        channel,
        `${role}: context compacted ($${decimals(result.costUsd, 3)})`,
      );
    } catch (e) {
      if (isAbort(e)) throw e;
      await this.human.notify(channel, `${role}: compact failed: ${errorText(e)}`);
    }
  }
}
