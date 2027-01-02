import path from "node:path";
import type { Seat } from "../../chat/seats.ts";
import type { Attachment, Toolkit } from "../../core/domain.ts";
import type { Secrets } from "../../core/secrets.ts";
import type { BotStatus, SlipMessage } from "../../core/wire.ts";
import { isAbort, sleep } from "../../std/aio.ts";
import { errorText, isSystemFailure } from "../../std/errors.ts";
import { splitForMessages } from "../../std/text.ts";
import { secretRefusal } from "../commands/table.ts";
import { labelOf, type Verb, verbs } from "../lines.ts";
import { type Project, type SteerResult, steer } from "../project.ts";
import { decide } from "../slips.ts";
import { BotAccess, type PressRight } from "./bot_access.ts";
import {
  BotAdmin,
  type BotPeople,
  type BotTokens,
  type BotView,
  type WorkChannels,
} from "./bot_admin.ts";
import { type Account, BotFile, type SavedSlip } from "./bot_file.ts";
import { ChatCommands, type PendingReject } from "./chat_commands.ts";
import { type FailureKind, FailureLog } from "./failure_log.ts";
import type { Hub } from "./hub.ts";
import {
  type ChatOutbox,
  Outbox,
  type OutboxRouting,
  type OutboxSending,
  type TailPreview,
} from "./outbox.ts";
import { type HeldSlip, SlipBook } from "./slip_book.ts";

interface Incoming<Id extends string | number> {
  user: Id;
  senderName: string;
  chat: string;
  text: string;
  images: () => Promise<Attachment[]>;
  reply: (text: string) => Promise<void>;
  seat?: Seat;
}

interface AdmittedMessage<Id extends string | number> {
  readonly incoming: Incoming<Id>;
  readonly project: Project;
  readonly account: Account | null;
  readonly isMember: boolean;
}

export interface BridgeTiming {
  readonly watchEveryMs?: number;
  readonly retryDelayMs?: number;
  readonly flushEveryMs?: number;
}

export interface BotSession {
  readonly error: string;
  run(signal: AbortSignal): Promise<void>;
}

export interface SessionSource {
  client(): object | null;
  open(): BotSession;
  onOff?(): void;
  retriesAtOnce?(session: BotSession): boolean;
}

export interface SlipAnswer {
  readonly verb: Verb;
  readonly reason?: string;
}

const SESSION_WATCH_INTERVAL_MS = 500;
const OFF_RETRY_MS = 2000;
const ASIDE_COMMAND = "/btw";
const ASIDE_PATTERN = /^\/btw(\s|$)/;
const REJECT_MODAL_PREFIX = "why";
export const REJECT_QUESTION = "What should change?";

export function restartNotice(commandPrefix: string = "/"): string {
  return `This slip is from before a restart: ${commandPrefix}approve or ${commandPrefix}reject <what to change> answers what waits now.`;
}

export function staleNotice(commandPrefix: string = "/"): string {
  return `that slip is not waiting any more; ${commandPrefix}approve or ${commandPrefix}reject answers what waits now`;
}

export function rejectModalId(key: string): string {
  return REJECT_MODAL_PREFIX + key;
}

export function rejectModalKeyOf(modalId: string): string | null {
  return modalId.startsWith(REJECT_MODAL_PREFIX) ? modalId.slice(REJECT_MODAL_PREFIX.length) : null;
}

export function withoutMention(text: string, botId: string): string {
  return text.replaceAll(`<@${botId}>`, "").replaceAll(`<@!${botId}>`, "").trim();
}

export interface SlipButton {
  verb: Verb;
  label: string;
  id: string;
}

const VERB_LETTERS: Record<Verb, string> = { approve: "a", chat: "c", reject: "r", deny: "d" };

export function slipButtons(ask: SlipMessage, key: string): SlipButton[] {
  return verbs(ask).map((verb) => ({
    verb,
    label: labelOf(verb, ask),
    id: VERB_LETTERS[verb] + key,
  }));
}

export function verbOfButton(id: string): Verb | null {
  return (Object.keys(VERB_LETTERS) as Verb[]).find((verb) => VERB_LETTERS[verb] === id[0]) ?? null;
}

export const OWNER_ANSWERS = "only the owner of this bot answers this, in the web UI";

export const WORK_ONLY =
  "luxebots: in this channel I work only with the people the owner allowed; ask me in another channel.";

function unmappedNotice(app: string, userId: string): string {
  return `luxebots: your account is not mapped to a server user yet (ask the admin to run /${app} map ${userId} <user>).`;
}

export abstract class ChatBridge<Id extends string | number> {
  protected readonly outbox: Outbox;
  protected readonly hub: Hub;
  protected readonly botFile: BotFile<Id>;
  private readonly access: BotAccess<Id>;
  private readonly admin: BotAdmin<Id>;
  private readonly commands: ChatCommands;
  private readonly tokenNames: readonly string[];
  private readonly watchEveryMs: number;
  protected readonly retryDelayMs: number;
  readonly name: string;
  readonly label: string;
  protected readonly prefix: string;
  private readonly failures: FailureLog = new FailureLog();
  protected readonly slipBook: SlipBook;
  private readonly pendingRejects = new Map<string, PendingReject>();

  protected constructor(
    root: string,
    hub: Hub,
    name: string,
    secrets: Secrets,
    tokenNames: readonly string[],
    timing: BridgeTiming = {},
  ) {
    this.hub = hub;
    this.tokenNames = tokenNames;
    this.watchEveryMs = timing.watchEveryMs ?? SESSION_WATCH_INTERVAL_MS;
    this.retryDelayMs = timing.retryDelayMs ?? OFF_RETRY_MS;
    this.name = name;
    this.label = name[0].toUpperCase() + name.slice(1);
    this.prefix = `${name}:`;
    this.botFile = new BotFile(path.join(root, `${name}.json`), (): void => hub.changed());
    this.access = new BotAccess(this.botFile, hub);
    this.slipBook = new SlipBook(this.botFile, hub, (key: string): void => this.slipGone(key));
    this.outbox = new Outbox(this.routing(), this.sendSide(), {
      flushEveryMs: timing.flushEveryMs,
    });
    this.commands = new ChatCommands(hub, {
      hello: (): string | null => this.startGreeting,
      stop: (chat: string): boolean => this.stop(chat),
      speak: (project: Project, chat: string, text: string): Promise<void> =>
        this.tellDeveloper(project, chat, text, {}),
      takePendingReject: (chat: string): PendingReject | undefined => this.takePendingReject(chat),
    });
    this.admin = new BotAdmin({ name, label: this.label }, this.botFile, secrets, tokenNames, {
      tokens: this.tokenSide(),
      view: this.viewSide(),
      people: this.peopleSide(),
    });
  }

  private tokenSide(): BotTokens {
    return {
      tokenWords: (): number => this.tokenWords,
      connect: (token: string): Promise<{ name: string; link: string }> => this.connect(token),
      drop: (): void => this.forgetClient(),
      tokenValues: (token: string): Record<string, string> => this.tokenValues(token),
      clearFailure: (): void => this.failures.clearAll(),
    };
  }

  private viewSide(): BotView {
    return {
      workChannels: (): WorkChannels | null => this.workChannels,
      reach: (): string => this.reachSteps,
      noBot: (): string => this.noBotHelp,
      connected: (): boolean => this.connected,
      error: (): string => this.error,
    };
  }

  private peopleSide(): BotPeople<Id> {
    return {
      company: (): boolean => this.company,
      parseUser: (text: string): Id | null => this.parseUser(text),
      mappedUser: (id: Id): Account | null => this.mappedUser(id),
      serverUser: (name: string): Account | null => this.hub.serverUser?.(name) ?? null,
      sendText: (chat: string, text: string): Promise<void> => this.sendText(chat, text),
      fail: (kind: FailureKind, text: string): void => this.fail(kind, text),
    };
  }

  private routing(): OutboxRouting {
    return {
      prefix: this.prefix,
      book: this.slipBook,
      projects: (): Iterable<Project> => this.hub.projects(),
      reporting: (): boolean => this.botFile.reports && this.connected,
      reportChat: async (): Promise<string | null> => {
        const { owner } = this.botFile;
        return owner === null ? null : await this.reportChat(owner);
      },
      connected: (): boolean => this.connected,
      sending: (): boolean => this.connected && this.botFile.isOn,
      mine: (chat: string, project: Project): boolean =>
        !this.company || this.access.chatBelongsTo(chat, project.user),
      decided: (chat: string, project: Project, channel: string, key: string): void =>
        this.forgetRejectOf(chat, project, channel, key),
    };
  }

  private forgetRejectOf(chat: string, project: Project, channel: string, key: string): void {
    const pending: PendingReject | undefined = this.pendingRejects.get(chat);
    if (pending?.project !== project) return;
    if (pending.slip.channel === channel && pending.slip.key === key) {
      this.pendingRejects.delete(chat);
    }
  }

  private sendSide(): OutboxSending {
    return {
      fail: (kind: FailureKind, text: string): void => this.fail(kind, text),
      split: (text: string): string[] => this.split(text),
      sendText: (chat: string, text: string): Promise<void> => this.sendText(chat, text),
      writing: (chat: string, preview: TailPreview): Promise<void> =>
        this.showRunningTail(chat, preview),
      sendSlip: (chat: string, parts: string[], key: string, ask: SlipMessage): Promise<void> =>
        this.sendSlip(chat, parts, key, slipButtons(ask, key)),
      slipMeta: (key: string): SavedSlip["posted"] => this.slipMeta(key),
    };
  }

  protected adoptStoredTokens(): string {
    return this.admin.adoptStoredTokens();
  }

  protected tokenValues(token: string): Record<string, string> {
    return { [this.tokenNames[0]]: token };
  }

  adopted(): Promise<void> {
    return this.admin.adopted();
  }

  get error(): string {
    return this.failures.text;
  }

  protected fail(kind: FailureKind, text: string): void {
    this.failures.record(kind, text);
  }

  protected recordRetryFailure(kind: FailureKind, text: string): void {
    this.failures.recordUnlessOtherKindShows(kind, text);
  }

  protected clearFailure(kind: FailureKind): void {
    this.failures.clear(kind);
  }

  protected async reportEventFailure(
    error: unknown,
    tell: (notice: string) => Promise<unknown>,
  ): Promise<void> {
    this.fail("event", errorText(error));
    await Promise.allSettled([tell(`failed: ${errorText(error)}`)]);
  }

  protected allowed(id: Id): boolean {
    return this.access.allowed(id);
  }

  protected owns(id: Id): boolean {
    return this.access.owns(id);
  }

  protected get company(): boolean {
    return this.access.company;
  }

  protected mappedUser(id: Id): Account | null {
    return this.access.mappedUser(id);
  }

  protected isUnmapped(id: Id): boolean {
    return this.access.isUnmapped(id);
  }

  protected pressRightOf(id: Id): PressRight {
    return this.access.pressRightOf(id);
  }

  protected running(chat: string): boolean {
    return this.outbox.running(chat);
  }

  protected abstract readonly noBotHelp: string;
  protected abstract readonly startGreeting: string | null;
  protected abstract get connected(): boolean;
  protected abstract serve(signal: AbortSignal): Promise<void>;
  protected abstract sendText(chat: string, text: string): Promise<void>;
  protected split(text: string): string[] {
    return splitForMessages(text, this.maxMessageChars);
  }
  protected abstract readonly maxMessageChars: number;
  protected abstract showRunningTail(chat: string, preview: TailPreview): Promise<void>;
  protected abstract sendSlip(
    chat: string,
    parts: string[],
    key: string,
    choices: SlipButton[],
  ): Promise<void>;
  protected slipMeta(_key: string): SavedSlip["posted"] {
    return undefined;
  }
  protected abstract reportChat(user: Id): string | Promise<string>;
  protected abstract parseUser(text: string): Id | null;
  protected abstract connect(token: string): Promise<{ name: string; link: string }>;
  protected abstract forgetClient(): void;
  protected readonly tokenWords: number = 1;
  protected readonly workChannels: WorkChannels | null = null;

  protected get reachSteps(): string {
    return "";
  }

  protected async sendLeadingParts(
    parts: readonly string[],
    send: (part: string) => Promise<unknown>,
  ): Promise<string> {
    for (const part of parts.slice(0, -1)) await send(part);
    return parts.at(-1) ?? "";
  }

  protected async linkOrEmpty(findLink: () => Promise<string>): Promise<string> {
    try {
      return await findLink();
    } catch (error) {
      if (!isSystemFailure(error)) throw error;
      return "";
    }
  }

  async run(signal: AbortSignal): Promise<void> {
    const stopFlushing = new AbortController();
    const flushing: Promise<void> = this.outbox.flushing(stopFlushing.signal);
    flushing.catch((error: unknown) => this.fail("pump", errorText(error)));
    try {
      await this.serve(signal);
    } catch (error) {
      if (!isAbort(error)) throw error;
    } finally {
      this.outbox.stopPumps();
      stopFlushing.abort();
    }
  }

  protected async holdSessions(signal: AbortSignal, source: SessionSource): Promise<void> {
    while (!signal.aborted) {
      const client: object | null = source.client();
      if (client === null || !this.botFile.isOn) {
        source.onOff?.();
        await sleep(this.retryDelayMs, signal);
        continue;
      }
      const { session, wasEnded } = await this.runSession(signal, client, source);
      if (signal.aborted) return;
      if (source.retriesAtOnce?.(session)) continue;
      if (session.error && !wasEnded) {
        this.fail("gateway", session.error);
        while (source.client() === client) await sleep(this.retryDelayMs, signal);
      }
    }
  }

  private async runSession(
    signal: AbortSignal,
    client: object,
    source: SessionSource,
  ): Promise<{ session: BotSession; wasEnded: boolean }> {
    this.clearFailure("gateway");
    const end = new AbortController();
    const abort = (): void => end.abort();
    signal.addEventListener("abort", abort);
    const session: BotSession = source.open();
    const watch: NodeJS.Timeout = setInterval(() => {
      if (source.client() !== client || !this.botFile.isOn) end.abort();
      if (session.error) this.recordRetryFailure("gateway", session.error);
      else this.clearFailure("gateway");
    }, this.watchEveryMs);
    try {
      await session.run(end.signal);
    } finally {
      clearInterval(watch);
      signal.removeEventListener("abort", abort);
      this.clearFailure("gateway");
    }
    return { session, wasEnded: end.signal.aborted };
  }

  protected async receive(incoming: Incoming<Id>): Promise<void> {
    if (!(incoming.seat === "guest" || (await this.admitSender(incoming)))) return;
    let account: Account | null = null;
    if (this.company) {
      account = this.mappedUser(incoming.user);
      if (account === null) {
        await incoming.reply(unmappedNotice(this.name, String(incoming.user)));
        return;
      }
      if (incoming.seat === undefined) this.botFile.bind(incoming.chat, incoming.user);
    }
    const isMember = !this.company && incoming.seat === undefined && !this.owns(incoming.user);
    const text: string = incoming.text.trim();
    const imagesOfTextless: Attachment[] | null = text ? null : await incoming.images();
    const project: Project = this.hub.currentProject(account?.name);
    this.startPumps();
    if (imagesOfTextless?.length === 0) {
      await project.channels.notify(incoming.chat, "luxebots reads text and photos only");
      return;
    }
    await this.route({ incoming, project, account, isMember }, text, imagesOfTextless);
  }

  private async route(
    message: AdmittedMessage<Id>,
    text: string,
    imagesOfTextless: Attachment[] | null,
  ): Promise<void> {
    const { incoming, project } = message;
    const refusal: string | null = this.secretRefusalFor(text);
    if (refusal) {
      await project.channels.notify(incoming.chat, refusal);
      return;
    }
    const seat: Seat | undefined = message.isMember ? "member" : incoming.seat;
    if (ASIDE_PATTERN.test(text)) {
      project.lobby.aside(incoming.chat, text.slice(ASIDE_COMMAND.length), { seat });
      return;
    }
    if (text.startsWith("/")) {
      await this.runCommand(message, text);
      return;
    }
    if (await this.rejectWithReason(incoming, text)) return;
    const images: Attachment[] = imagesOfTextless ?? (await incoming.images());
    const spoken: string = incoming.seat ? `${incoming.senderName}: ${text}` : text;
    await this.tellDeveloper(project, incoming.chat, spoken, { images, seat });
  }

  private async runCommand(message: AdmittedMessage<Id>, text: string): Promise<void> {
    const { incoming, project, account } = message;
    const { chat } = incoming;
    if (incoming.seat) {
      await project.channels.notify(chat, "commands go in a DM with the bot, from its owner");
      return;
    }
    const seat: "member" | "owner" = message.isMember ? "member" : "owner";
    await this.commands.run({ project, chat, text, seat, account });
  }

  private async rejectWithReason({ chat, user }: Incoming<Id>, reason: string): Promise<boolean> {
    const awaited: PendingReject | undefined = this.pendingRejects.get(chat);
    if (awaited === undefined || !this.access.canAnswerSlip(user, awaited.project)) return false;
    const pending: PendingReject | undefined = this.takePendingReject(chat);
    if (pending === undefined) return false;
    pending.project.approvals.denyForText(chat, reason);
    await decide(pending.project, chat, pending.slip, "reject", reason);
    return true;
  }

  private async tellDeveloper(
    project: Project,
    chat: string,
    text: string,
    options: { images?: Attachment[]; seat?: Seat },
  ): Promise<void> {
    if (!(await this.hub.loggedIn())) {
      await project.channels.notify(chat, "not logged in: type /login in the web UI");
      return;
    }
    const kit: Toolkit | undefined = this.hub.noToolsKit;
    const sent: SteerResult = steer(project, chat, text, {
      images: options.images ?? [],
      seat: options.seat,
      ...(kit ? { kit } : {}),
    });
    if (!sent.told) this.outboxOf(chat, project.repo).turn = sent.turn;
  }

  protected secretRefusalFor(text: string): string | null {
    const why: string | null = secretRefusal(text, "app");
    return why && `luxebots: ${why}, not ${this.label}: it would keep it on its servers.`;
  }

  private async admitSender(incoming: Incoming<Id>): Promise<boolean> {
    const seen: "in" | "asked" | "quiet" = this.botFile.admitOrRequest(
      incoming.user,
      incoming.senderName,
      incoming.text,
      incoming.chat,
    );
    if (seen === "asked") {
      await incoming.reply(
        "luxebots: I asked the owner of this bot to let you in. You will get a message here when they do.",
      );
    }
    return seen === "in";
  }

  protected stop(chat: string): boolean {
    return this.outbox.stopTurn(chat);
  }

  protected stopFromThread(chat: string, channelId: string, user: Id): void {
    if (!this.botFile.channels.includes(channelId) || this.allowed(user)) this.stop(chat);
  }

  private takePendingReject(chat: string): PendingReject | undefined {
    const pending: PendingReject | undefined = this.pendingRejects.get(chat);
    this.pendingRejects.delete(chat);
    return pending;
  }

  protected expectReason(chat: string, project: Project, slip: SlipMessage): void {
    this.pendingRejects.set(chat, { project, slip });
  }

  protected async answerHeldSlip(key: string, answer: SlipAnswer): Promise<boolean> {
    const held: HeldSlip | undefined = this.slipBook.take(key);
    if (held === undefined) return false;
    await decide(held.project, held.chat, held.ask, answer.verb, answer.reason ?? "");
    return true;
  }

  protected isOtherUsersSlip(user: Id, key: string): boolean {
    const held: HeldSlip | undefined = this.slipBook.peek(key);
    return held !== undefined && !this.access.canAnswerSlip(user, held.project);
  }

  protected slipGone(_key: string): void {}

  protected outboxOf(chat: string, root?: string): ChatOutbox {
    return this.outbox.out(chat, root);
  }

  protected startPumps(): void {
    this.outbox.startPumps();
  }

  protected flush(chat: string, out: ChatOutbox): Promise<void> {
    return this.outbox.flush(chat, out);
  }

  drained(): Promise<void> {
    return this.outbox.drained();
  }

  command(arg: string): Promise<string> {
    return this.admin.command(arg);
  }

  status(): BotStatus {
    return this.admin.status();
  }
}
