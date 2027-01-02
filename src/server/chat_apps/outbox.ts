import { randomBytes } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import type { ChannelMessage, SlipMessage } from "../../core/wire.ts";
import { INBOX_CHAT } from "../../mail/inbox.ts";
import { ROUTINES_CHAT } from "../../reports/routines.ts";
import { isAbort, type Queue, sleep, type TaskHandle } from "../../std/aio.ts";
import { errorText } from "../../std/errors.ts";
import { ChatTranscriber, SLIP, slipText } from "../lines.ts";
import type { Project } from "../project.ts";
import { chatOf, listSlips } from "../slips.ts";
import type { SavedSlip } from "./bot_file.ts";
import type { SlipBook } from "./slip_book.ts";

export interface ChatOutbox {
  lines: ChatTranscriber;
  text: string;
  turn: TaskHandle<void> | null;
  live: boolean;
  slips: PendingSlip[];
}

export interface PendingSlip {
  readonly project: Project;
  readonly ask: SlipMessage;
}

export interface OutboxOptions {
  readonly now?: () => number;
  readonly flushEveryMs?: number;
}

interface Follower {
  readonly stop: AbortController;
  queue: Queue<ChannelMessage> | null;
  isRouting: boolean;
}

export interface TailPreview {
  readonly tail: string;
  readonly isRunning: boolean;
  readonly isSlipNext: boolean;
}

const FLUSH_INTERVAL_MS = 1000;
export const OUTBOX_IDLE_MS = 10 * 60 * 1000;
const SLIP_KEY_BYTES = 4;

const CODE_OR_LINK =
  /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)|\[([^[\]]*)\]\(\s*((?:[^\s()]|\([^\s()]*\))+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;

function writtenLink(whole: string, label: string, url: string): string {
  const name: string = label.trim();
  if (name === url) return whole;
  if (name && url.startsWith("source:")) return name;
  return name ? `${name} (${url})` : url;
}

function isBehind({ queue, isRouting }: Follower): boolean {
  return isRouting || (queue !== null && !queue.empty());
}

export function plainLinks(text: string): string {
  let rewritten: string = text;
  for (let before = ""; before !== rewritten; ) {
    before = rewritten;
    rewritten = before.replace(
      CODE_OR_LINK,
      (whole: string, code?: string, label?: string, url?: string): string =>
        code ?? writtenLink(whole, label ?? "", url ?? ""),
    );
  }
  return rewritten;
}

export interface OutboxRouting {
  readonly prefix: string;
  readonly book: SlipBook;
  projects(): Iterable<Project>;
  reporting(): boolean;
  reportChat(): Promise<string | null>;
  connected(): boolean;
  sending(): boolean;
  mine(chat: string, project: Project): boolean;
  decided(chat: string, project: Project, channel: string, key: string): void;
}

export interface OutboxSending {
  fail(kind: "pump" | "send", text: string): void;
  split(text: string): string[];
  sendText(chat: string, text: string): Promise<void>;
  writing(chat: string, preview: TailPreview): Promise<void>;
  sendSlip(chat: string, parts: string[], key: string, ask: SlipMessage): Promise<void>;
  slipMeta(key: string): SavedSlip["posted"];
}

export class Outbox {
  private readonly routing: OutboxRouting;
  private readonly sending: OutboxSending;
  private readonly now: () => number;
  private readonly flushEveryMs: number;
  private readonly outboxes = new Map<string, ChatOutbox>();
  private readonly lastUsedAt = new WeakMap<ChatOutbox, number>();
  private readonly followers = new Map<Project, Follower>();

  constructor(
    routing: OutboxRouting,
    sending: OutboxSending,
    { now = (): number => Date.now(), flushEveryMs = FLUSH_INTERVAL_MS }: OutboxOptions = {},
  ) {
    this.routing = routing;
    this.sending = sending;
    this.now = now;
    this.flushEveryMs = flushEveryMs;
  }

  get(chat: string): ChatOutbox | undefined {
    return this.outboxes.get(chat);
  }

  all(): [string, ChatOutbox][] {
    return [...this.outboxes];
  }

  running(chat: string): boolean {
    return this.outboxes.get(chat)?.turn?.done === false;
  }

  stopTurn(chat: string): boolean {
    const turn: TaskHandle<void> | null | undefined = this.outboxes.get(chat)?.turn;
    if (!turn || turn.done) return false;
    turn.abort();
    return true;
  }

  out(chat: string, root?: string): ChatOutbox {
    let outbox: ChatOutbox | undefined = this.outboxes.get(chat);
    if (outbox === undefined) {
      outbox = {
        lines: new ChatTranscriber(new Set(), { chat, box: true }),
        text: "",
        turn: null,
        live: false,
        slips: [],
      };
      this.outboxes.set(chat, outbox);
    }
    this.lastUsedAt.set(outbox, this.now());
    if (root !== undefined) outbox.lines.inRepo(root);
    return outbox;
  }

  startPumps(): void {
    for (const project of this.routing.projects()) {
      if (this.followers.has(project)) continue;
      const follower: Follower = { stop: new AbortController(), queue: null, isRouting: false };
      this.followers.set(project, follower);
      this.follow(project, follower).catch((error: unknown) => {
        this.sending.fail("pump", errorText(error));
      });
    }
  }

  stopPumps(): void {
    for (const follower of this.followers.values()) follower.stop.abort();
    this.followers.clear();
  }

  async drained(): Promise<void> {
    do await setImmediate();
    while ([...this.followers.values()].some(isBehind));
  }

  private async follow(project: Project, follower: Follower): Promise<void> {
    const queue: Queue<ChannelMessage> = project.channels.subscribe();
    follower.queue = queue;
    follower.isRouting = true;
    try {
      await this.routeWaitingSlips(project);
      while (true) {
        follower.isRouting = false;
        const message: ChannelMessage = await queue.get(follower.stop.signal);
        follower.isRouting = true;
        try {
          await this.route(project, message);
        } catch (error) {
          this.sending.fail("pump", errorText(error));
        }
      }
    } catch (error) {
      if (!isAbort(error)) throw error;
    } finally {
      follower.isRouting = false;
      project.channels.unsubscribe(queue);
    }
  }

  private async routeWaitingSlips(project: Project): Promise<void> {
    const waiting: SlipMessage[] = listSlips(project);
    const rebound: Set<SlipMessage> = this.routing.book.rebind(project, waiting);
    for (const ask of waiting) {
      if (!rebound.has(ask)) await this.route(project, ask);
    }
  }

  private async route(project: Project, message: ChannelMessage): Promise<void> {
    const channel: string = message.channel ?? "";
    if (channel === INBOX_CHAT || channel === ROUTINES_CHAT) {
      if (message.type === "notify" && this.routing.reporting()) {
        await this.report(`\n${message.text}\n`);
      }
      return;
    }
    const chat: string = chatOf(project, channel);
    if (!chat.startsWith(this.routing.prefix) || !this.routing.mine(chat, project)) return;
    const outbox: ChatOutbox = this.out(chat, project.repo);
    if (channel !== chat) outbox.lines.watch(channel);
    else this.trackDeveloper(outbox, message);
    this.append(outbox, message);
    if (message.type === "decision") {
      this.withdrawSlips(outbox, channel, message.key);
      this.routing.book.decided(project, channel, message.key);
      this.routing.decided(chat, project, channel, message.key);
    }
    this.queueSlips(outbox, project);
  }

  private trackDeveloper(outbox: ChatOutbox, message: ChannelMessage): void {
    const ownTraceKind: string | null =
      message.type === "trace" && (message.parent ?? null) === null ? message.kind : null;
    if (ownTraceKind === "delta") outbox.live = true;
    else if (ownTraceKind === "result" || message.type === "notify") outbox.live = false;
  }

  private append(outbox: ChatOutbox, message: ChannelMessage): void {
    const asksBefore: number = outbox.lines.asks.length;
    const line: string | null = outbox.lines.textOf(message);
    if (line && outbox.lines.asks.length === asksBefore) outbox.text += line;
  }

  private withdrawSlips(outbox: ChatOutbox, channel: string, key: string): void {
    outbox.slips = outbox.slips.filter(({ ask }) => !(ask.channel === channel && ask.key === key));
  }

  private queueSlips(outbox: ChatOutbox, project: Project): void {
    for (const ask of outbox.lines.takeAsks()) {
      this.withdrawSlips(outbox, ask.channel, ask.key);
      outbox.slips.push({ project, ask });
    }
  }

  private async report(text: string): Promise<void> {
    const chat: string | null = await this.routing.reportChat();
    if (chat !== null) this.out(chat).text += text;
  }

  async flushing(signal: AbortSignal): Promise<void> {
    try {
      while (true) {
        if (this.routing.connected()) this.startPumps();
        else this.stopPumps();
        await sleep(this.flushEveryMs, signal);
        if (this.routing.sending()) await this.flushEvery(signal);
      }
    } catch (error) {
      if (!isAbort(error)) throw error;
    }
  }

  private async flushEvery(signal: AbortSignal): Promise<void> {
    for (const [chat, outbox] of this.outboxes) {
      if (signal.aborted) return;
      try {
        await this.flush(chat, outbox);
      } catch (error) {
        this.sending.fail("send", errorText(error));
        outbox.text = "";
        outbox.slips = [];
      }
      if (this.isIdle(outbox)) this.outboxes.delete(chat);
    }
  }

  private isIdle(outbox: ChatOutbox): boolean {
    return (
      outbox.turn === null &&
      !outbox.live &&
      outbox.text === "" &&
      outbox.slips.length === 0 &&
      this.now() - (this.lastUsedAt.get(outbox) ?? 0) >= OUTBOX_IDLE_MS
    );
  }

  async flush(chat: string, outbox: ChatOutbox): Promise<void> {
    if (outbox.turn?.done) {
      outbox.turn = null;
      outbox.live = false;
    }
    const isRunning: boolean = outbox.live || outbox.turn !== null;
    const taken: string = outbox.text;
    const parts: string[] = this.sending.split(plainLinks(taken));
    const tail: string = isRunning && outbox.slips.length === 0 ? (parts.pop() ?? "") : "";
    for (const part of parts) await this.sending.sendText(chat, part);
    outbox.text = tail + outbox.text.slice(taken.length);
    await this.sending.writing(chat, { tail, isRunning, isSlipNext: outbox.slips.length > 0 });
    await this.sendSlips(chat, outbox);
  }

  private async sendSlips(chat: string, outbox: ChatOutbox): Promise<void> {
    for (let next = outbox.slips.shift(); next !== undefined; next = outbox.slips.shift()) {
      const { project, ask } = next;
      const key: string = randomBytes(SLIP_KEY_BYTES).toString("hex");
      this.routing.book.hold(key, { project, chat, ask });
      const slip: string = slipText(ask);
      const cut: string[] = this.sending.split(slip);
      await this.sending.sendSlip(chat, cut.length > 0 ? cut : [slip], key, ask);
      if (SLIP[ask.kind].kept) this.routing.book.save(key, this.sending.slipMeta(key));
    }
  }
}
