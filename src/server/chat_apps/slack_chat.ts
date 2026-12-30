import type { Seat } from "../../chat/seats.ts";
import { Secrets } from "../../core/secrets.ts";
import type { SlipMessage } from "../../core/wire.ts";
import {
  MESSAGE_CHARS,
  Socket,
  type SocketApi,
  Web,
  type WebApi,
} from "../../integrations/slack_bot.ts";
import { errorText, SystemFailureError } from "../../std/errors.ts";
import type { Json } from "../../std/values.ts";
import { rejectTarget, type Verb } from "../lines.ts";
import type { SavedSlip } from "./bot_file.ts";
import {
  type BridgeTiming,
  ChatBridge,
  OWNER_ANSWERS,
  REJECT_QUESTION,
  rejectModalId,
  rejectModalKeyOf,
  restartNotice,
  type SlipButton,
  staleNotice,
  verbOfButton,
} from "./chat_bridge.ts";
import type { Hub } from "./hub.ts";
import { STOP_BUTTON_ID } from "./live_message.ts";
import type { TailPreview } from "./outbox.ts";
import {
  isDirectChannel,
  type Routed,
  SlackChannels,
  type SlackFile,
  type SlackMessage,
} from "./slack_channels.ts";
import { plainText, SlackOut } from "./slack_out.ts";
import { SlackPeople } from "./slack_people.ts";
import type { Verdict } from "./slip_book.ts";

interface SlackChatDependencies extends BridgeTiming {
  web?: (token: string) => WebApi;
  socket?: (token: string, onEvent: (type: string, payload: Json) => Json | undefined) => SocketApi;
  clock?: () => number;
  secrets?: Secrets;
}

type SlashCommand = {
  channel_id?: string;
  user_id?: string;
  text?: string;
  response_url?: string;
};
type Interactive = {
  type?: string;
  trigger_id?: string;
  user?: { id?: string };
  channel?: { id?: string };
  container?: { channel_id?: string; message_ts?: string; thread_ts?: string };
  message?: { ts?: string; thread_ts?: string; text?: string };
  actions?: { action_id?: string }[];
  view?: {
    callback_id?: string;
    private_metadata?: string;
    state?: { values?: Record<string, Record<string, { value?: string | null }>> };
  };
};
type AuthTest = { user: string; user_id?: string; bot_id?: string; team_id?: string };

interface SlipMessagePlace {
  channel: string;
  ts: string;
  text: string;
}

interface Click {
  readonly payload: Interactive;
  readonly user: string;
  readonly channel: string;
  readonly threadTs: string | undefined;
  readonly chat: string;
  readonly buttonId: string;
}

interface SlackTokens {
  readonly app: string;
  readonly bot: string;
}

const APP_TOKEN_PREFIX = "xapp-";
const BOT_TOKEN_PREFIX = "xoxb-";
const CHANNEL_ID = /^[CG][A-Z0-9]+$/;
const MEMBER_ID = /^[UW][A-Z0-9]+$/;
const MODAL_TITLE_MAX_CHARS = 24;
const COMMAND_PREFIX = "/lux ";
const NOT_A_DM = "use /lux in a direct message with the bot";
const NOT_ALLOWED = "not allowed";
const BUTTON_STYLE_OF_VERB: Record<Verb, string | undefined> = {
  approve: "primary",
  chat: undefined,
  reject: "danger",
  deny: "danger",
};

function slackTokens(typed: string): Partial<SlackTokens> {
  const words: string[] = typed.split(/\s+/);
  return {
    app: words.find((word) => word.startsWith(APP_TOKEN_PREFIX)),
    bot: words.find((word) => word.startsWith(BOT_TOKEN_PREFIX)),
  };
}

function completeTokens(typed: string): SlackTokens | null {
  const { app, bot } = slackTokens(typed);
  return app && bot ? { app, bot } : null;
}

function missingTokensError(typed: string): SystemFailureError {
  const { app, bot } = slackTokens(typed);
  const missing: string[] = [];
  if (!app) missing.push("the app-level token (xapp-…)");
  if (!bot) missing.push("the bot token (xoxb-…)");
  return new SystemFailureError(`missing ${missing.join(" and ")}: both tokens are needed`);
}

function unescapeSlack(text: string): string {
  return text
    .replace(/<([^<>|]+)(?:\|([^<>]*))?>/g, (_, target: string, label?: string): string => {
      if (target[0] === "#" && label) return `#${label}`;
      return target[0] === "!" ? `@${target.slice(1)}` : target;
    })
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

async function withTokenNamed<Result>(
  tokenName: string,
  work: () => Promise<Result>,
): Promise<Result> {
  try {
    return await work();
  } catch (error) {
    throw new SystemFailureError(`${tokenName}: ${errorText(error)}`);
  }
}

export class SlackChat extends ChatBridge<string> {
  private web: WebApi | null;
  private readonly clock: () => number;
  private readonly channels: SlackChannels;
  private readonly slackOut: SlackOut;
  protected override readonly tokenWords = 2;

  protected override tokenValues(token: string): Record<string, string> {
    const tokens: SlackTokens | null = completeTokens(token);
    return tokens ? { "slack.app_token": tokens.app, "slack.bot_token": tokens.bot } : {};
  }

  protected readonly noBotHelp: string =
    "Slack: no bot yet. Make a Slack app from docs/slack-app-manifest.json (api.slack.com/apps," +
    " Create New App, From a manifest), install it to your workspace and make an app-level token" +
    " with the connections:write scope. Then paste both tokens (xapp-… and xoxb-…) under" +
    " Connections in the web UI (or type /slack token <xapp-…> <xoxb-…> there): the reply has the" +
    " link to the bot.";
  protected readonly startGreeting = null;

  protected override get reachSteps(): string {
    const { link } = this.botFile;
    const opening: string = link
      ? `Open ${link}, or find the bot under Apps in Slack, and`
      : "Find the bot under Apps in Slack and";
    const steps =
      `${opening} send it a message in its Messages tab: it waits under Connections in the web UI until you` +
      " Allow it (or /slack allow <member id>, from More in your Slack profile). Commands go through" +
      " /lux (/lux help).";
    return this.company
      ? `${steps} Map each Slack member to a server user with /slack map <member id> <user>.`
      : `${steps} In a channel, anyone may @mention it (read-only thread); in a channel opened with /slack channel add <channel id>, allowed users have code written.`;
  }

  private readonly makeWeb: (token: string) => WebApi;
  private readonly makeSocket: NonNullable<SlackChatDependencies["socket"]>;
  private token: string;
  private readonly people: SlackPeople;
  protected readonly posted = new Map<string, SlipMessagePlace>();
  protected readonly pending = new Set<Promise<void>>();
  private tail: Promise<void> = Promise.resolve();

  constructor(root: string, hub: Hub, dependencies: SlackChatDependencies = {}) {
    super(
      root,
      hub,
      "slack",
      dependencies.secrets ?? Secrets.inHome(root),
      ["slack.app_token", "slack.bot_token"],
      dependencies,
    );
    this.makeWeb = dependencies.web ?? ((token: string): WebApi => new Web(token));
    this.makeSocket =
      dependencies.socket ??
      ((token: string, onEvent: (type: string, payload: Json) => Json | undefined): SocketApi =>
        new Socket(token, onEvent, {
          onError: (error: unknown): void => this.fail("event", errorText(error)),
        }));
    this.clock = dependencies.clock ?? ((): number => performance.now());
    this.token = this.adoptStoredTokens();
    const tokens: SlackTokens | null = completeTokens(this.token);
    this.web = tokens ? this.makeWeb(tokens.bot) : null;
    this.people = new SlackPeople(this.prefix, (): WebApi => this.api());
    this.channels = new SlackChannels({
      prefix: this.prefix,
      api: (): WebApi => this.api(),
      clock: (): number => this.clock(),
      company: (): boolean => this.company,
      allowed: (user: string): boolean => this.allowed(user),
      workChannels: (): readonly string[] => this.botFile.channels,
      post: (chat: string, text: string): Promise<unknown> => this.slackOut.post(chat, text),
      running: (chat: string): boolean => this.running(chat),
      fail: (kind: "event", text: string): void => this.fail(kind, text),
    });
    this.slackOut = new SlackOut({
      prefix: this.prefix,
      api: (): WebApi => this.api(),
      clock: (): number => this.clock(),
      team: (): Promise<string> => this.channels.team(),
      fail: (kind: "send", text: string): void => this.fail(kind, text),
    });
    this.channels.botId = this.botFile.bot;
    for (const saved of this.botFile.slips) {
      if (saved.posted) this.posted.set(saved.key, { ...saved.posted });
    }
  }

  private api(): WebApi {
    if (this.web === null) throw new Error("no bot");
    return this.web;
  }

  protected get connected(): boolean {
    return this.web !== null;
  }

  protected serve(signal: AbortSignal): Promise<void> {
    return this.holdSessions(signal, {
      client: (): WebApi | null => (completeTokens(this.token) ? this.web : null),
      open: (): SocketApi =>
        this.makeSocket(
          slackTokens(this.token).app ?? "",
          (type: string, payload: Json): Json | undefined => this.event(type, payload),
        ),
    });
  }

  protected override slipGone(key: string): void {
    this.posted.delete(key);
  }

  event(type: string, payload: Json): Json | undefined {
    try {
      if (type === "events_api") {
        this.runInOrder(() => this.message((payload.event ?? {}) as SlackMessage));
      } else if (type === "slash_commands") {
        return this.luxCommand(payload as SlashCommand);
      } else if (type === "interactive") {
        return this.interactive(payload as Interactive);
      }
    } catch (error) {
      this.fail("event", errorText(error));
    }
    return undefined;
  }

  private runInOrder(work: () => Promise<void>): void {
    const run: Promise<void> = this.tail.then(work);
    this.tail = run.catch((): void => {});
    this.trackWork(run);
  }

  private runNow(work: () => Promise<unknown>): void {
    this.trackWork(work());
  }

  private trackWork(run: Promise<unknown>): void {
    const done: Promise<void> = run.then(
      (): void => {},
      (error: unknown): void => this.fail("event", errorText(error)),
    );
    this.pending.add(done);
    done.then(() => this.pending.delete(done));
  }

  private async message(message: SlackMessage): Promise<void> {
    const routed: Routed | null = await this.channels.route(message);
    if (routed === null) return;
    if (routed.isDirect) this.people.inDm(routed.user, routed.chat);
    await this.receiveFrom(routed, message.files ?? []);
  }

  private luxCommand(command: SlashCommand): Json | undefined {
    const channel: string = command.channel_id ?? "";
    const user: string | undefined = command.user_id;
    if (!isDirectChannel(channel) || !user) {
      return { response_type: "ephemeral", text: NOT_A_DM };
    }
    const typed: string = (command.text ?? "").trim().replace(/^\/+/, "");
    this.runInOrder(() => this.runInOwnDm(user, this.prefix + channel, typed, command));
    return undefined;
  }

  private async runInOwnDm(
    user: string,
    chat: string,
    typed: string,
    command: SlashCommand,
  ): Promise<void> {
    try {
      if ((await this.reportChat(user)) !== chat) {
        await this.api().respond(command.response_url ?? "", {
          response_type: "ephemeral",
          text: NOT_A_DM,
        });
        return;
      }
    } catch (error) {
      this.fail("event", errorText(error));
      return;
    }
    await this.receiveFrom({ user, chat, text: typed ? `/${typed}` : "/help" }, []);
  }

  private async receiveFrom(
    { user, chat, text, seat }: { user: string; chat: string; text: string; seat?: Seat },
    files: SlackFile[],
  ): Promise<void> {
    this.slackOut.spoke(chat, user);
    const post = async (notice: string): Promise<void> => {
      await this.slackOut.post(chat, notice);
    };
    try {
      await this.receive({
        user,
        senderName: await this.people.name(user),
        chat,
        text: unescapeSlack(text),
        seat,
        images: () => this.people.images(files, seat === "guest"),
        reply: post,
      });
    } catch (error) {
      await this.reportEventFailure(error, post);
    }
  }

  private interactive(payload: Interactive): Json | undefined {
    const user: string = payload.user?.id ?? "";
    if (payload.type === "view_submission") return this.rejectReasonSubmitted(payload, user);
    if (payload.type === "block_actions") this.runNow(() => this.click(payload, user));
    return undefined;
  }

  private removeButtonsOf(payload: Interactive, channel: string): Promise<unknown> {
    const messageTs: string | undefined = payload.message?.ts ?? payload.container?.message_ts;
    const text: string | undefined = payload.message?.text;
    return messageTs && text ? this.slackOut.edit(channel, messageTs, text, []) : Promise.resolve();
  }

  private async answerIfSlipGone({ payload, channel, user }: Click, key: string): Promise<boolean> {
    const verdict: Verdict = this.slipBook.verdictOf(key);
    if (verdict === "live") return false;
    if (verdict === "unknown") {
      await this.slackOut.ephemeral(channel, user, restartNotice(COMMAND_PREFIX));
    }
    await this.removeButtonsOf(payload, channel);
    return true;
  }

  private async click(payload: Interactive, user: string): Promise<void> {
    const channel: string = payload.channel?.id ?? payload.container?.channel_id ?? "";
    const threadTs: string | undefined = payload.message?.thread_ts ?? payload.container?.thread_ts;
    const isChannel: boolean = channel !== "" && !isDirectChannel(channel);
    const chat: string =
      isChannel && threadTs ? `${this.prefix}${channel}:${threadTs}` : this.prefix + channel;
    const buttonId: string = payload.actions?.[0]?.action_id ?? "";
    const click: Click = { payload, user, channel, threadTs, chat, buttonId };
    if (isChannel) await this.clickInChannel(click);
    else await this.clickInDm(click);
  }

  private verbOfClick(buttonId: string): Verb | null {
    return buttonId.length > 1 ? verbOfButton(buttonId) : null;
  }

  private async clickInChannel({ channel, user, threadTs, chat, buttonId }: Click): Promise<void> {
    if (buttonId === STOP_BUTTON_ID) {
      if (this.running(chat)) this.stopFromThread(chat, channel, user);
      return;
    }
    if (this.verbOfClick(buttonId) !== null) {
      await this.slackOut.ephemeral(channel, user, OWNER_ANSWERS, threadTs);
    }
  }

  private async clickInDm(click: Click): Promise<void> {
    const { channel, user, chat, buttonId } = click;
    if (!this.allowed(user) || this.isUnmapped(user)) {
      await this.slackOut.ephemeral(channel, user, NOT_ALLOWED);
      return;
    }
    if (buttonId === STOP_BUTTON_ID) {
      this.stop(chat);
      return;
    }
    const verb: Verb | null = this.verbOfClick(buttonId);
    if (verb === null) return;
    if (this.pressRightOf(user) !== "answerer") {
      await this.slackOut.ephemeral(channel, user, OWNER_ANSWERS);
      return;
    }
    await this.answerFromClick(click, buttonId.slice(1), verb);
  }

  private async answerFromClick(click: Click, key: string, verb: Verb): Promise<void> {
    const { channel, user, payload } = click;
    if (await this.answerIfSlipGone(click, key)) return;
    if (this.isOtherUsersSlip(user, key)) {
      await this.slackOut.ephemeral(channel, user, OWNER_ANSWERS);
      return;
    }
    if (verb === "reject") {
      await this.openRejectModal(payload.trigger_id, channel, key);
      return;
    }
    await this.removeSlipButtons(key);
    await this.answerHeldSlip(key, { verb });
  }

  private async openRejectModal(
    triggerId: string | undefined,
    channel: string,
    key: string,
  ): Promise<void> {
    const ask: SlipMessage | undefined = this.slipBook.peek(key)?.ask;
    await this.api().call("views.open", {
      trigger_id: triggerId,
      view: {
        type: "modal",
        callback_id: rejectModalId(key),
        private_metadata: channel,
        title: plainText(`Reject ${rejectTarget(ask)}`.slice(0, MODAL_TITLE_MAX_CHARS)),
        submit: plainText("Reject"),
        close: plainText("Cancel"),
        blocks: [
          {
            type: "input",
            block_id: "why",
            label: plainText(REJECT_QUESTION),
            element: { type: "plain_text_input", action_id: "why", multiline: true },
          },
        ],
      },
    });
  }

  private async removeSlipButtons(key: string): Promise<void> {
    const place: SlipMessagePlace | undefined = this.posted.get(key);
    if (place !== undefined) await this.slackOut.edit(place.channel, place.ts, place.text, []);
  }

  private tellPrivately(channel: string, user: string, text: string): void {
    this.runNow(() => this.slackOut.ephemeral(channel, user, text));
  }

  private rejectReasonSubmitted(payload: Interactive, user: string): Json | undefined {
    const key: string | null = rejectModalKeyOf(payload.view?.callback_id ?? "");
    if (key === null) return undefined;
    const channel: string = payload.view?.private_metadata ?? "";
    const right: "stranger" | "member" | "answerer" = this.pressRightOf(user);
    if (right !== "answerer") {
      this.tellPrivately(channel, user, right === "stranger" ? NOT_ALLOWED : OWNER_ANSWERS);
      return undefined;
    }
    const verdict: Verdict = this.slipBook.verdictOf(key);
    if (verdict === "answered") {
      return { response_action: "errors", errors: { why: staleNotice(COMMAND_PREFIX) } };
    }
    if (verdict === "unknown") {
      this.tellPrivately(channel, user, restartNotice(COMMAND_PREFIX));
      return undefined;
    }
    if (this.isOtherUsersSlip(user, key)) {
      this.tellPrivately(channel, user, OWNER_ANSWERS);
      return undefined;
    }
    return this.rejectWith(key, payload.view?.state?.values?.why?.why?.value ?? "");
  }

  private rejectWith(key: string, reason: string): Json | undefined {
    const refusal: string | null = this.secretRefusalFor(reason);
    if (refusal) return { response_action: "errors", errors: { why: refusal } };
    this.runNow(async () => {
      await this.removeSlipButtons(key);
      await this.answerHeldSlip(key, { verb: "reject", reason });
    });
    return undefined;
  }

  protected readonly maxMessageChars: number = MESSAGE_CHARS;

  protected sendText(chat: string, text: string): Promise<void> {
    return this.slackOut.finish(chat, text);
  }

  protected showRunningTail(chat: string, { tail, isRunning }: TailPreview): Promise<void> {
    return this.slackOut.show(chat, tail, isRunning);
  }

  protected async sendSlip(
    chat: string,
    parts: string[],
    key: string,
    choices: SlipButton[],
  ): Promise<void> {
    const buttons = [
      {
        type: "actions",
        elements: choices.map((choice: SlipButton): Json => {
          const style: string | undefined = BUTTON_STYLE_OF_VERB[choice.verb];
          return {
            type: "button",
            ...(style ? { style } : {}),
            text: plainText(choice.label),
            action_id: choice.id,
          };
        }),
      },
    ];
    const { channel } = this.slackOut.targetOf(chat);
    const last: string = await this.sendLeadingParts(
      parts,
      (part: string): Promise<unknown> => this.slackOut.post(chat, part),
    );
    const message: { ts: string } = await this.slackOut.post(chat, last, buttons);
    this.posted.set(key, { channel, ts: message.ts, text: last });
  }

  protected override slipMeta(key: string): SavedSlip["posted"] {
    return this.posted.get(key);
  }

  protected reportChat(user: string): Promise<string> {
    return this.people.directMessageOf(user);
  }

  protected override readonly workChannels = {
    valid: CHANNEL_ID,
    refusal: "a Slack channel id starts with C or G (from View channel details)",
    unopened: "in a channel, the bot only reads",
  };

  protected parseUser(text: string): string | null {
    return MEMBER_ID.test(text) ? text : null;
  }

  private forgetSlips(): void {
    this.posted.clear();
    this.slipBook.forget();
  }

  private forgetClientState(): void {
    this.slackOut.reset();
    this.people.clear();
  }

  protected async connect(token: string): Promise<{ name: string; link: string }> {
    const tokens: SlackTokens | null = completeTokens(token);
    if (tokens === null) throw missingTokensError(token);
    const web: WebApi = this.makeWeb(tokens.bot);
    const identity: AuthTest = await withTokenNamed(
      "bot token",
      async () => (await web.call("auth.test")) as AuthTest,
    );
    await withTokenNamed("app-level token", () =>
      this.makeWeb(tokens.app).call("apps.connections.open"),
    );
    this.web = web;
    if (!identity.bot_id || identity.bot_id !== this.channels.botId) this.forgetSlips();
    this.channels.adopt(identity);
    this.botFile.setBot(this.channels.botId);
    this.forgetClientState();
    this.token = token;
    const link: string = await this.linkOrEmpty(() => this.appLink(web, identity));
    return { name: identity.user, link };
  }

  private async appLink(web: WebApi, identity: AuthTest): Promise<string> {
    const reply = (await web.call("bots.info", { bot: identity.bot_id ?? "" })) as {
      bot?: { app_id?: string };
    };
    if (!reply.bot?.app_id) return "";
    return `https://slack.com/app_redirect?app=${reply.bot.app_id}&team=${identity.team_id}`;
  }

  protected forgetClient(): void {
    this.web = null;
    this.forgetSlips();
    this.forgetClientState();
    this.channels.clear();
    this.token = "";
  }
}
