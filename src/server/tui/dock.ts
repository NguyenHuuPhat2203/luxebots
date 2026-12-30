import type { SlipMessage } from "../../core/wire.ts";
import { answerOf, labelOf, slipText, type Verb, verbs } from "../lines.ts";
import { ApiError, type Client } from "./client.ts";
import { type Look, MarkdownPainter, slipFrame } from "./style.ts";

const CHOICE_DIGIT = /^[1-9]$/;

export interface DockHost {
  readonly look: Look;
  readonly client: Client;
  showBlock(block: string): void;
  note(text: string): void;
  fail(error: unknown): void;
  refreshStatus(): void;
  refreshPrompt(): void;
  slipShown(): void;
}

function isSlip(slip: SlipMessage, channel: string, key: string): boolean {
  return slip.channel === channel && slip.key === key;
}

function titleOf(ask: SlipMessage): string {
  return (slipText(ask).split("\n")[0] ?? "").replace(/\*\*|`/g, "");
}

function keysHint(ask: SlipMessage): string {
  const count: number = verbs(ask).length;
  return verbs(ask).includes("deny")
    ? `1-${count} or y/n, then Enter · Esc denies at once · or type a message to deny it and say why`
    : `1-${count} or y/n, then Enter · or type a reply`;
}

function typedVerb(ask: SlipMessage, line: string): Verb | undefined {
  const word: string = line.trim().toLowerCase();
  const all: readonly Verb[] = verbs(ask);
  if (CHOICE_DIGIT.test(word)) return all[Number(word) - 1];
  if (word === "y") return all[0];
  return word === "n" ? all.at(-1) : undefined;
}

export class SlipDock {
  private readonly host: DockHost;
  private waiting: SlipMessage[] = [];
  private readonly drawn: Set<SlipMessage> = new Set();
  private rejecting: SlipMessage | null = null;

  constructor(host: DockHost) {
    this.host = host;
  }

  get slips(): readonly SlipMessage[] {
    return this.waiting;
  }

  get first(): SlipMessage | undefined {
    return this.waiting[0];
  }

  get rejectingSlip(): SlipMessage | null {
    return this.rejecting;
  }

  reset(): void {
    this.waiting = [];
    this.drawn.clear();
    this.rejecting = null;
  }

  status(): string | null {
    if (this.rejecting) return "reject: say what to change · Enter sends · Esc cancels";
    const ask: SlipMessage | undefined = this.waiting[0];
    return ask ? `needs you: ${titleOf(ask)} · ${keysHint(ask)}` : null;
  }

  private frameOf(ask: SlipMessage): string[] {
    const painter: MarkdownPainter = new MarkdownPainter(this.host.look);
    const [, ...rest] = slipText(ask).split("\n");
    const choices: string = verbs(ask)
      .map((verb: Verb, index: number): string => `${index + 1} ${labelOf(verb, ask)}`)
      .join("   ");
    const body: string[] = rest.map((line: string): string => painter.line(line));
    return slipFrame(this.host.look, {
      title: titleOf(ask),
      body: [...body, "", choices],
      foot: keysHint(ask),
    });
  }

  private showFirst(): void {
    const ask: SlipMessage | undefined = this.waiting[0];
    if (ask === undefined || this.drawn.has(ask)) return;
    this.drawn.add(ask);
    this.host.showBlock(`${this.frameOf(ask).join("\n")}\n`);
    this.host.slipShown();
  }

  add(ask: SlipMessage): void {
    const isWaiting: boolean = this.waiting.some((slip: SlipMessage): boolean =>
      isSlip(slip, ask.channel, ask.key),
    );
    if (isWaiting) return;
    this.waiting.push(ask);
    this.showFirst();
  }

  drop(channel: string, key: string): void {
    const first: SlipMessage | undefined = this.waiting[0];
    this.waiting = this.waiting.filter((slip: SlipMessage): boolean => !isSlip(slip, channel, key));
    if (this.rejecting && isSlip(this.rejecting, channel, key)) {
      this.rejecting = null;
      this.host.refreshPrompt();
    }
    if (this.waiting[0] !== first) this.showFirst();
  }

  syncWaiting(asks: readonly SlipMessage[]): void {
    const first: SlipMessage | undefined = this.waiting[0];
    this.waiting = this.waiting.filter((slip: SlipMessage): boolean =>
      asks.some((ask: SlipMessage): boolean => isSlip(ask, slip.channel, slip.key)),
    );
    if (this.waiting[0] !== first) this.showFirst();
    for (const ask of asks) this.add(ask);
  }

  private async answer(ask: SlipMessage, verb: Verb, reason: string = ""): Promise<void> {
    try {
      const done = await this.host.client.answer(ask.channel, ask.key, {
        ...answerOf(verb),
        reason,
      });
      this.drop(ask.channel, ask.key);
      if (done.note) this.host.note(done.note);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) this.drop(ask.channel, ask.key);
      this.host.fail(error);
    }
    this.host.refreshStatus();
  }

  escape(): boolean {
    if (this.rejecting) {
      this.rejecting = null;
      this.host.refreshPrompt();
      this.host.refreshStatus();
      return true;
    }
    const ask: SlipMessage | undefined = this.waiting[0];
    if (ask && verbs(ask).includes("deny")) {
      void this.answer(ask, "deny");
      return true;
    }
    return false;
  }

  private takeRejectReason(text: string): boolean {
    const ask: SlipMessage | null = this.rejecting;
    if (ask === null) return false;
    this.rejecting = null;
    this.host.refreshPrompt();
    void this.answer(ask, "reject", text.trim());
    return true;
  }

  takeTyped(text: string, { isWholeMessage }: { isWholeMessage: boolean }): boolean {
    if (this.takeRejectReason(text)) return true;
    const ask: SlipMessage | undefined = this.waiting[0];
    if (!ask || !isWholeMessage) return false;
    const verb: Verb | undefined = typedVerb(ask, text);
    const word: string = text.trim();
    if (verb === "reject") {
      this.rejecting = ask;
      this.host.refreshPrompt();
      this.host.refreshStatus();
    } else if (verb) {
      void this.answer(ask, verb);
    } else if (CHOICE_DIGIT.test(word)) {
      this.host.note(`there is no choice ${word}: 1-${verbs(ask).length}, or y/n`);
    } else return false;
    return true;
  }
}
