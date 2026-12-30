/** The slips waiting for the human in a terminal chat: the one in line is put up as a frame once, the keys answer it, a Reject asks for its reason. */
import type { SlipMessage } from "../../core/wire.ts";
import { answerOf, labelOf, slipText, type Verb, verbs } from "../lines.ts";
import { ApiError, type Client } from "./client.ts";
import { frame, type Look, Md } from "./style.ts";

/** What the dock asks of the chat it is in. */
export interface DockHost {
  readonly look: Look;
  readonly client: Client;
  /** a block of text put on the screen after what is unfinished, and no blank line is owed after it */
  showBlock(text: string): void;
  note(text: string): void;
  fail(e: unknown): void;
  sync(): void;
  markNow(): void;
  /** a slip was put in front of the human */
  shown(): void;
}

export class SlipDock {
  private readonly host: DockHost;
  private waiting: SlipMessage[] = [];
  private readonly drawn = new Set<SlipMessage>();
  /** A Reject waits for its reason: the slip it is for. */
  private rejecting: SlipMessage | null = null;

  constructor(host: DockHost) {
    this.host = host;
  }

  /** The slips waiting, the first is the one the keys answer. */
  get slips(): readonly SlipMessage[] {
    return this.waiting;
  }

  get first(): SlipMessage | undefined {
    return this.waiting[0];
  }

  /** The slip a Reject is asking the reason for, if any. */
  get reason(): SlipMessage | null {
    return this.rejecting;
  }

  /** Another chat is opened: nothing waits here. */
  reset(): void {
    this.waiting = [];
    this.drawn.clear();
    this.rejecting = null;
  }

  /** What the status line says while a slip waits or a reason is asked for; null when neither. */
  status(): string | null {
    if (this.rejecting) return "reject: say what to change · Enter sends · Esc cancels";
    const ask = this.waiting[0];
    return ask ? `needs you: ${this.title(ask)} · ${this.hint(ask)}` : null;
  }

  private title(ask: SlipMessage): string {
    return (slipText(ask).split("\n")[0] ?? "").replace(/\*\*|`/g, "");
  }

  private hint(ask: SlipMessage): string {
    const n = verbs(ask).length;
    return verbs(ask).includes("deny")
      ? `1-${n} or y/n, then Enter · Esc denies at once · or type a message to deny it and say why`
      : `1-${n} or y/n, then Enter · or type a reply`;
  }

  /** A slip as a frame: its text, the numbered choices, and the keys. */
  private frameOf(ask: SlipMessage): string[] {
    const md = new Md(this.host.look);
    const [, ...rest] = slipText(ask).split("\n");
    const choices = verbs(ask)
      .map((v, i) => `${i + 1} ${labelOf(v, ask)}`)
      .join("   ");
    return frame(
      this.host.look,
      this.title(ask),
      [...rest.map((l) => md.line(l)), "", choices],
      this.hint(ask),
    );
  }

  /** The first slip in line is put in front of the human, once. */
  private show(): void {
    const ask = this.waiting[0];
    if (ask === undefined || this.drawn.has(ask)) return;
    this.drawn.add(ask);
    this.host.showBlock(`${this.frameOf(ask).join("\n")}\n`);
    this.host.shown();
  }

  add(ask: SlipMessage): void {
    if (this.waiting.some((s) => s.channel === ask.channel && s.key === ask.key)) return;
    this.waiting.push(ask);
    this.show();
  }

  /** The slip `key` of `channel` is answered or gone. */
  drop(channel: string, key: string): void {
    const was = this.waiting[0];
    this.waiting = this.waiting.filter((s) => !(s.channel === channel && s.key === key));
    if (this.rejecting && this.rejecting.channel === channel && this.rejecting.key === key) {
      this.rejecting = null;
      this.host.markNow();
    }
    if (this.waiting[0] !== was) this.show();
  }

  /** What the server says now waits: the slips that no longer do are dropped, the new ones put up. */
  keep(mine: readonly SlipMessage[]): void {
    const waiting = (s: SlipMessage) =>
      mine.some((a) => a.channel === s.channel && a.key === s.key);
    const first = this.waiting[0];
    this.waiting = this.waiting.filter(waiting);
    if (this.waiting[0] !== first) this.show();
    for (const a of mine) this.add(a);
  }

  private async answer(ask: SlipMessage, verb: Verb, reason = ""): Promise<void> {
    try {
      const done = await this.host.client.answer(ask.channel, ask.key, {
        ...answerOf(verb),
        reason,
      });
      this.drop(ask.channel, ask.key);
      if (done.note) this.host.note(done.note);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) this.drop(ask.channel, ask.key);
      this.host.fail(e);
    }
    this.host.sync();
  }

  /** What a line that is a digit, `y` or `n` and nothing else answers `ask` with; undefined for any other line. */
  private verbOf(ask: SlipMessage, line: string): Verb | undefined {
    const word = line.trim().toLowerCase();
    const all = verbs(ask);
    if (/^[1-9]$/.test(word)) return all[Number(word) - 1];
    return word === "y" ? all[0] : word === "n" ? all.at(-1) : undefined;
  }

  /** Esc: a pending Reject is cancelled (true), else the waiting slip that takes a Deny is denied (true); false: nothing here for it. */
  escape(): boolean {
    if (this.rejecting) {
      this.rejecting = null;
      this.host.markNow();
      this.host.sync();
      return true;
    }
    const ask = this.waiting[0];
    if (ask && verbs(ask).includes("deny")) {
      void this.answer(ask, "deny");
      return true;
    }
    return false;
  }

  /**
   * A line typed while a slip waits or a Reject asks for its reason: it is the reason, or a
   * choice (a digit, `y`, `n`), or it names a choice that is none; true: the dock took it.
   * `whole`: no half-written message is waiting in the draft, so the line may be an answer.
   */
  typed(text: string, whole: boolean): boolean {
    if (this.rejecting) {
      const ask = this.rejecting;
      this.rejecting = null;
      this.host.markNow();
      void this.answer(ask, "reject", text.trim());
      return true;
    }
    const ask = this.waiting[0];
    if (!ask || !whole) return false;
    const verb = this.verbOf(ask, text);
    if (verb === "reject") {
      this.rejecting = ask;
      this.host.markNow();
      this.host.sync();
    } else if (verb) {
      void this.answer(ask, verb);
    } else if (/^[1-9]$/.test(text.trim())) {
      this.host.note(`there is no choice ${text.trim()}: 1-${verbs(ask).length}, or y/n`); // the slip waits
    } else return false;
    return true;
  }
}
