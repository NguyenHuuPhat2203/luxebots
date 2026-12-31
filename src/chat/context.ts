import { randomBytes } from "node:crypto";
import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import { newBrainRequest } from "../core/domain.ts";
import { chatSource, type UiLog } from "../core/uilog.ts";
import type { ForkBody } from "../core/wire.ts";
import type { Humans } from "../orchestrator/ports.ts";
import { isAbort } from "../std/aio.ts";
import type { Background } from "../std/background.ts";
import { errorText } from "../std/errors.ts";
import { decimals } from "../std/text.ts";
import type { Approvals } from "./approvals.ts";
import type { Point, Rewinds } from "./rewinds.ts";

const FORK_ID_BYTES = 4;

export class ForkRefused extends Error {
  override name = "ForkRefused";
}

interface ForkableMessage {
  source: "web" | "tui";
  text: string;
  point: Point;
  rewinds: Rewinds;
}

export interface ContextOptions {
  readonly sessions: SessionStore;
  readonly log: UiLog;
  readonly brain: Brain;
  readonly human: Humans;
  readonly background: Background;
  readonly where: (channel: string) => string;
  readonly approvals?: Approvals | null;
  readonly rewinds?: Rewinds | null;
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

  constructor(options: ContextOptions) {
    this.sessions = options.sessions;
    this.log = options.log;
    this.brain = options.brain;
    this.human = options.human;
    this.background = options.background;
    this.where = options.where;
    this.approvals = options.approvals ?? null;
    this.rewinds = options.rewinds ?? null;
  }

  new(channel: string): string[] {
    this.approvals?.forget(channel);
    this.rewinds?.unfork(channel);
    return this.sessions.clearAll(channel);
  }

  clear(channel: string): string[] {
    this.log.clear(channel);
    this.rewinds?.drop(channel);
    const dropped = this.new(channel);
    this.approvals?.erased(channel);
    return dropped;
  }

  fork(chat: string, row: number): ForkBody {
    const { source, text, point, rewinds } = this.forkableMessage(chat, row);
    const channel = `${source}:${randomBytes(FORK_ID_BYTES).toString("hex")}`;
    const kept = this.log.fork(chat, channel, row);
    this.approvals?.inherit(chat, channel);
    rewinds.inherit(
      chat,
      channel,
      kept.flatMap((message) =>
        message.type === "human" && message.client ? [message.client] : [],
      ),
    );
    if (point.session !== null) {
      rewinds.fork(channel, point.who, { session: point.session, messageId: point.messageId });
    }
    return { channel, text };
  }

  compact(channel: string): string[] {
    const open: string[] = this.sessions.openRoles(channel);
    for (const role of open) {
      this.background.spawn((signal) => this.compactOne(channel, role, signal));
    }
    return open;
  }

  private forkableMessage(chat: string, row: number): ForkableMessage {
    const source = chatSource(chat, []);
    if (this.rewinds === null || (source !== "web" && source !== "tui")) {
      throw new ForkRefused("only a web or terminal chat can be forked");
    }
    const said = this.log.messageAt(chat, row);
    if (said === null || said.type !== "human") {
      throw new ForkRefused("that is not a message of yours in this chat");
    }
    const point: Point | null = said.client ? this.rewinds.point(chat, said.client) : null;
    if (point === null) {
      throw new ForkRefused(
        "this message cannot be forked: it was sent before forks were kept, or no developer turn ran for it",
      );
    }
    if (point.session !== null && point.messageId === null) {
      throw new ForkRefused(
        "this chat's developer ran on another provider: only a Claude Code session can be forked",
      );
    }
    return { source, text: said.text, point, rewinds: this.rewinds };
  }

  private async compactOne(channel: string, role: string, signal: AbortSignal): Promise<void> {
    const request = newBrainRequest({
      systemPrompt: "",
      instruction: "/compact",
      cwd: this.where(channel),
      maxCalls: 1,
      sessionId: this.sessions.get(channel, role),
    });
    try {
      const result = await this.brain.run(request, undefined, signal);
      this.sessions.set(channel, role, result.sessionId);
      await this.human.notify(
        channel,
        `${role}: context compacted ($${decimals(result.costUsd, 3)})`,
      );
    } catch (error) {
      if (isAbort(error)) throw error;
      await this.human.notify(channel, `${role}: compact failed: ${errorText(error)}`);
    }
  }
}
