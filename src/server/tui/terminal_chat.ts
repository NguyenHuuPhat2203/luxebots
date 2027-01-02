import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import type { Writable } from "node:stream";
import type { ChannelMessage, SlipMessage } from "../../core/wire.ts";
import { errorText } from "../../std/errors.ts";
import { ChatTranscriber, verbs } from "../lines.ts";
import { ApiError, type Client, type LiveStream } from "./client.ts";
import { SlipDock } from "./dock.ts";
import { type ModelChoice, OwnCommands } from "./own.ts";
import { Screen, type Terminal, type TerminalInput } from "./screen.ts";
import { humanLines, type Look, MARK } from "./style.ts";
import { Transcript } from "./transcript.ts";
import { TurnStatus } from "./turn_status.ts";

const REPLAYED_LINES = 20;
const INTERRUPT_AGAIN_MS = 2000;
const TOOL_STATUS_MAX_CHARS = 40;

type SendKind = "steer" | "follow_up";
type MessageOf<Kind extends ChannelMessage["type"]> = Extract<ChannelMessage, { type: Kind }>;

export interface TerminalChatOptions extends ModelChoice {
  client: Client;
  screen: Screen;
}

function newChatId(): string {
  return `tui:${randomBytes(4).toString("hex")}`;
}

export class TuiChat {
  protected readonly client: Client;
  protected readonly screen: Screen;
  private readonly look: Look;
  protected readonly ownCommands: OwnCommands;
  protected readonly slipDock: SlipDock;
  protected chat: string = "";
  protected lines: ChatTranscriber;
  private readonly transcript: Transcript;
  private readonly status: TurnStatus = new TurnStatus((): void => this.refreshStatus());
  private draft: string[] = [];
  private interruptArmedAt: number = 0;
  private stream: LiveStream | null = null;
  private exit: ((code: number) => void) | null = null;

  constructor(options: TerminalChatOptions) {
    this.client = options.client;
    this.screen = options.screen;
    this.look = options.screen.look;
    this.transcript = new Transcript(this.look, (text: string): void => this.screen.print(text));
    this.ownCommands = this.newOwnCommands(options);
    this.slipDock = this.newSlipDock();
    this.lines = this.newLines(newChatId());
    this.bindKeys();
  }

  private newOwnCommands({ client, screen, model, effort }: TerminalChatOptions): OwnCommands {
    return new OwnCommands(
      {
        client,
        screen,
        chat: (): string => this.chat,
        showLines: (lines: string[]): void => {
          this.transcript.flush();
          this.transcript.showLines(lines);
        },
        note: (text: string): void => this.transcript.note(text),
        fail: (error: unknown): void => this.fail(error),
        open: (chat: string): Promise<void> => this.open(chat),
        paste: (text: string): void => this.paste(text),
        quit: (): void => this.exit?.(0),
      },
      { model, effort },
    );
  }

  private newSlipDock(): SlipDock {
    return new SlipDock({
      look: this.look,
      client: this.client,
      showBlock: (block: string): void => this.transcript.showBlock(block),
      note: (text: string): void => this.transcript.note(text),
      fail: (error: unknown): void => this.fail(error),
      refreshStatus: (): void => this.refreshStatus(),
      refreshPrompt: (): void => this.refreshPrompt(),
      slipShown: (): void => this.slipShown(),
    });
  }

  private bindKeys(): void {
    this.screen.onKeys({
      enter: (text: string): void => this.enter(text, "steer"),
      altEnter: (text: string): void => this.enter(text, "follow_up"),
      escape: (): void => this.escape(),
      paste: (text: string): void => this.paste(text),
      tab: (): void => void this.ownCommands.complete(),
      interrupt: (): void => this.interrupt(),
      endOfFile: (): void => this.endOfFile(),
      inputEnded: (): void => this.exit?.(0),
    });
  }

  private newLines(chat: string): ChatTranscriber {
    this.chat = chat;
    return new ChatTranscriber([], { chat, box: true, root: this.client.repo });
  }

  protected flush(): void {
    this.transcript.flush();
  }

  protected fail(error: unknown): void {
    this.transcript.flush();
    const why: string =
      error instanceof ApiError ? error.message : `cannot reach the server: ${errorText(error)}`;
    this.screen.error(`error: ${why}`);
    this.transcript.endBlock();
  }

  private statusLine(): string {
    const slip: string | null = this.slipDock.status();
    if (slip !== null) return slip;
    if (this.status.isRunning) return this.status.runningLine();
    return [
      path.basename(this.client.repo),
      this.ownCommands.label,
      this.status.pausedNote(),
      "/keys",
    ]
      .filter(Boolean)
      .join(" · ");
  }

  private refreshStatus(): void {
    this.screen.status(this.statusLine());
  }

  private refreshPrompt(): void {
    if (this.slipDock.rejectingSlip) this.screen.prompt("reject> ");
    else this.screen.prompt(this.draft.length > 0 ? "… " : MARK);
  }

  private setDraft(lines: string[]): void {
    this.draft = lines;
    this.screen.setDraft(lines);
    this.refreshPrompt();
  }

  protected slipShown(): void {}

  protected echoes(): boolean {
    return true;
  }

  private escape(): void {
    if (!this.slipDock.escape() && this.status.isRunning) void this.stop();
  }

  private async stop(): Promise<void> {
    try {
      const stopped = await this.client.stop(this.chat);
      const unread: string[] = [...stopped.back, ...stopped.followUps].map(
        (message): string => message.text,
      );
      if (unread.length > 0) this.paste(unread.join("\n"));
    } catch (error) {
      this.fail(error);
    }
  }

  private interrupt(): void {
    if (this.screen.line !== "" || this.draft.length > 0) {
      this.setDraft([]);
      this.screen.setLine("");
    } else if (this.slipDock.rejectingSlip) this.escape();
    else if (Date.now() - this.interruptArmedAt < INTERRUPT_AGAIN_MS) this.exit?.(0);
    else {
      this.interruptArmedAt = Date.now();
      this.transcript.note("press Ctrl+C again within 2 s to leave");
    }
  }

  private endOfFile(): void {
    if (this.draft.length > 0) {
      this.transcript.note("a message is half written: Ctrl+C clears it, then Ctrl+D leaves");
    } else this.exit?.(0);
  }

  private paste(text: string): void {
    const line: string = this.screen.line;
    const cursor: number = this.screen.cursor;
    const parts: string[] = (line.slice(0, cursor) + text + line.slice(cursor)).split("\n");
    const last: string = parts.pop() ?? "";
    if (parts.length > 0) this.setDraft([...this.draft, ...parts]);
    this.screen.setLine(last, last.length - (line.length - cursor));
  }

  private enter(text: string, kind: SendKind): void {
    const isWholeMessage: boolean = this.draft.length === 0;
    if (this.slipDock.takeTyped(text, { isWholeMessage })) return;
    if (kind === "steer" && text.endsWith("\\")) {
      this.setDraft([...this.draft, text.slice(0, -1)]);
      return;
    }
    const message: string = [...this.draft, text].join("\n");
    if (isWholeMessage) this.screen.remember(message);
    else this.setDraft([]);
    if (message.trim() !== "") void this.submit(message, kind);
  }

  private async submit(text: string, kind: SendKind): Promise<void> {
    try {
      if (text.startsWith("/") && (await this.ownCommands.run(text))) return;
      await this.send(text, kind);
    } catch (error) {
      this.fail(error);
      if (!text.startsWith("/")) this.paste(text);
    } finally {
      this.refreshStatus();
    }
  }

  protected send(text: string, kind: SendKind): Promise<void> {
    const choice: ModelChoice = this.ownCommands.picked();
    return this.client.say(this.chat, text, { id: randomUUID(), kind, ...choice });
  }

  protected setBusy(isRunning: boolean): void {
    if (isRunning) this.status.start();
    else if (this.status.isRunning) {
      this.flush();
      this.status.finish();
    }
  }

  private showHuman(message: MessageOf<"human">): void {
    if (message.channel !== this.chat || !this.echoes()) return;
    this.transcript.flush();
    const isSteering: boolean = message.told === true;
    this.transcript.showLines(["", ...humanLines(this.look, message.text, { isSteering }), ""]);
    if (message.told && message.client) this.status.unreadIds.add(message.client);
  }

  private takeQueue(message: MessageOf<"queue">): void {
    if (message.channel !== this.chat) return;
    this.status.queuedCount = message.cards.length;
    this.status.isPaused = message.paused !== null;
  }

  private noteTool(message: MessageOf<"trace">): void {
    if (message.channel !== this.chat || message.kind !== "tool_use" || message.parent) return;
    const firstLine: string = message.text.split("\n")[0] ?? "";
    const detail: string = firstLine.slice(0, TOOL_STATUS_MAX_CHARS);
    this.status.currentTool = `${message.tool ?? "tool"} ${detail}`.trim();
  }

  private showLine(message: ChannelMessage): void {
    const text: string | null = this.lines.textOf(message);
    const asks: SlipMessage[] = this.lines.takeAsks();
    if (asks.length > 0) {
      for (const ask of asks) this.slipDock.add(ask);
    } else if (text) this.transcript.showStreamed(text);
  }

  private applyMessage(message: ChannelMessage): void {
    switch (message.type) {
      case "human":
        this.showHuman(message);
        return;
      case "delivered":
        this.status.unreadIds.delete(message.client);
        return;
      case "queue":
        this.takeQueue(message);
        return;
      case "decision":
        this.slipDock.drop(message.channel, message.key);
        break;
      case "trace":
        this.noteTool(message);
        break;
    }
    this.showLine(message);
    if (message.type === "turn" && message.channel === this.chat) this.onTurn(message);
  }

  protected onTurn(message: MessageOf<"turn">): void {
    this.setBusy(message.running);
  }

  protected handle(message: ChannelMessage): void {
    try {
      this.applyMessage(message);
    } catch (error) {
      this.screen.error(`internal error: ${errorText(error)}`);
    }
    this.refreshStatus();
  }

  protected async watchFeatures(): Promise<void> {
    for (const feature of await this.client.features()) {
      if (feature.chat === this.chat) this.lines.watch(feature.id);
    }
  }

  protected ofChat(asks: SlipMessage[]): SlipMessage[] {
    return asks.filter(
      (ask: SlipMessage): boolean =>
        ask.channel === this.chat || this.lines.featureIds.has(ask.channel),
    );
  }

  private async followFeaturesThenResync(again: boolean): Promise<void> {
    try {
      await this.watchFeatures();
      const [chats, asks, queues] = await Promise.all([
        this.client.chats(),
        this.client.slips(),
        this.client.queues(),
      ]);
      this.setBusy(chats.find((row): boolean => row.id === this.chat)?.running ?? false);
      this.status.queuedCount = queues[this.chat]?.cards.length ?? 0;
      this.status.isPaused = (queues[this.chat]?.paused ?? null) !== null;
      this.slipDock.syncWaiting(this.ofChat(asks));
      if (again) this.transcript.note("reconnected");
    } catch (error) {
      this.fail(error);
    }
    this.refreshStatus();
  }

  private replayedLines(log: ChannelMessage[]): string[] {
    const shown: string[] = [];
    const replay: Transcript = new Transcript(this.look, (text: string): void => {
      shown.push(...text.split("\n").slice(0, -1));
    });
    for (const message of log) {
      if (message.type === "human") {
        const own: string[] = humanLines(this.look, message.text, { isSteering: false });
        replay.showLines(["", ...own, ""]);
      } else {
        const text: string | null = this.lines.textOf(message);
        this.lines.takeAsks();
        if (text) replay.showStreamed(text);
      }
    }
    replay.flush();
    return shown.slice(-REPLAYED_LINES);
  }

  private async replay(chat: string): Promise<void> {
    const log: ChannelMessage[] = await this.client.log(chat);
    const shown: string[] = this.replayedLines(log);
    this.screen.seed(
      log.flatMap((message: ChannelMessage): string[] =>
        message.type === "human" && !message.text.includes("\n") ? [message.text] : [],
      ),
    );
    this.transcript.note(`${chat}: the last lines`);
    if (shown.length > 0) this.transcript.showBlock(`${shown.join("\n")}\n`);
    this.transcript.endBlock();
  }

  async open(chat: string | null): Promise<void> {
    this.setBusy(false);
    this.slipDock.reset();
    this.status.resetQueue();
    this.transcript.reset();
    this.lines = this.newLines(chat ?? newChatId());
    this.setDraft([]);
    if (chat !== null) await this.replay(chat);
    if (this.stream) await this.followFeaturesThenResync(false);
    this.refreshStatus();
  }

  private async chatToResume(): Promise<string | null> {
    const newest: string | undefined = (await this.ownCommands.earlier())[0]?.id;
    if (newest === undefined) {
      this.transcript.note("no earlier terminal chat in this folder: a new one");
    }
    return newest ?? null;
  }

  async run({ resume }: { resume: boolean }): Promise<number> {
    const done: PromiseWithResolvers<number> = Promise.withResolvers<number>();
    this.exit = done.resolve;
    try {
      await this.open(resume ? await this.chatToResume() : null);
      this.stream = this.client.stream({
        onMessage: (message: ChannelMessage): void => this.handle(message),
        onUp: (again: boolean): void => void this.followFeaturesThenResync(again),
        onDown: (): void => this.transcript.note("connection lost, retrying"),
      });
      await this.stream.ready;
      this.transcript.note(`luxebots · ${this.client.repo} · /keys lists the keys, /quit leaves`);
      this.refreshStatus();
      return await done.promise;
    } finally {
      this.stream?.close();
      this.setBusy(false);
      this.screen.close();
    }
  }
}

export class PrintChat extends TuiChat {
  private hasTurn: boolean = false;
  private finish: ((code: number) => void) | null = null;

  protected override echoes(): boolean {
    return false;
  }

  protected override slipShown(): void {
    this.finish?.(1);
  }

  protected override onTurn(message: MessageOf<"turn">): void {
    if (message.running) this.hasTurn = true;
    super.onTurn(message);
    if (!message.running) this.finish?.(message.ended === "done" ? 0 : 1);
  }

  private async isTurnRunning(): Promise<boolean> {
    const chats = await this.client.chats();
    return chats.find((row): boolean => row.id === this.chat)?.running ?? false;
  }

  private async drainStream(): Promise<void> {
    await this.client.chats();
  }

  private async failIfTurnEndedUnseen(end: (code: number) => void): Promise<void> {
    try {
      const isRunning: boolean = await this.isTurnRunning();
      if (this.hasTurn && !isRunning) {
        this.screen.error(
          "the connection dropped and the turn ended meanwhile: its end was not seen",
        );
        end(1);
      }
    } catch (error) {
      this.fail(error);
      end(1);
    }
  }

  private async stopUnanswerableToolCall(): Promise<boolean> {
    const first: SlipMessage | undefined = this.slipDock.first;
    if (!first || !verbs(first).includes("deny")) return false;
    await this.client.stop(this.chat).catch((): undefined => undefined);
    this.screen.error(
      "a tool call waits for a human, and nobody can answer it here: the turn is stopped",
    );
    return true;
  }

  private async hasWaitingSlips(): Promise<boolean> {
    await this.watchFeatures();
    const waiting: SlipMessage[] = this.ofChat(await this.client.slips());
    for (const ask of waiting) this.slipDock.add(ask);
    if (waiting.length === 0 && this.slipDock.slips.length === 0) return false;
    this.screen.error("a slip waits for a human: answer it in the web UI or in `luxebots chat`");
    return true;
  }

  private async turnCode(text: string, end: PromiseWithResolvers<number>): Promise<number> {
    await this.send(text, "steer");
    await this.drainStream();
    const isRunning: boolean = await this.isTurnRunning();
    if (!this.hasTurn && !isRunning) end.resolve(0);
    const code: number = await end.promise;
    this.flush();
    if (await this.stopUnanswerableToolCall()) return 1;
    return (await this.hasWaitingSlips()) ? 1 : code;
  }

  async once(text: string): Promise<number> {
    const [command, ...args] = text.trim().split(/\s+/);
    if (command === "/export") return (await this.ownCommands.exportToFile(args)) ? 0 : 1;
    const end: PromiseWithResolvers<number> = Promise.withResolvers<number>();
    this.finish = end.resolve;
    this.hasTurn = !text.startsWith("/");
    const stream: LiveStream = this.client.stream({
      onMessage: (message: ChannelMessage): void => this.handle(message),
      onUp: (again: boolean): void => {
        if (again) void this.failIfTurnEndedUnseen(end.resolve);
      },
    });
    try {
      await stream.ready;
      return await this.turnCode(text, end);
    } catch (error) {
      this.fail(error);
      return 1;
    } finally {
      stream.close();
      this.setBusy(false);
    }
  }
}

export interface RunOptions extends ModelChoice {
  client: Client;
  input: TerminalInput;
  output: Terminal;
  errorOutput?: Writable;
  env: NodeJS.ProcessEnv;
  resume: boolean;
  print?: string;
}

export async function runChat(options: RunOptions): Promise<number> {
  const { client, input, output, env, print, model, effort } = options;
  const isTerminal: boolean = output.isTTY === true && input.isTTY === true;
  const live: boolean = print === undefined && isTerminal && env.TERM !== "dumb";
  const color: boolean = output.isTTY === true && !env.NO_COLOR;
  const screen: Screen = new Screen(input, output, {
    live,
    color,
    errorOutput: options.errorOutput,
  });
  const chatOptions: TerminalChatOptions = { client, screen, model, effort };
  try {
    if (print !== undefined) return await new PrintChat(chatOptions).once(print);
    if (!live) {
      screen.error('luxebots chat: needs a terminal; use -p "text" to send one message');
      return 1;
    }
    return await new TuiChat(chatOptions).run({ resume: options.resume });
  } catch (error) {
    screen.error(`error: ${error instanceof ApiError ? error.message : errorText(error)}`);
    return 1;
  } finally {
    screen.close();
  }
}
