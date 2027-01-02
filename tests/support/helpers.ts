import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { Roster } from "../../src/agents/roster.ts";
import { ClaudeAuth } from "../../src/brains/auth.ts";
import { type Brain, FakeBrain } from "../../src/brains/brain.ts";
import { ClaudeCli, MIN_CLAUDE } from "../../src/brains/claude_cli.ts";
import { ClaudeModels } from "../../src/brains/claude_models.ts";
import { InMemorySessionStore } from "../../src/brains/sessions.ts";
import { Approvals } from "../../src/chat/approvals.ts";
import { Changes } from "../../src/chat/changes.ts";
import { Context } from "../../src/chat/context.ts";
import { Fleet } from "../../src/chat/fleet.ts";
import type { ChatHumans } from "../../src/chat/humans.ts";
import { Lobby, type LobbyOptions } from "../../src/chat/lobby.ts";
import { Rewinds } from "../../src/chat/rewinds.ts";
import { Steering } from "../../src/chat/steering.ts";
import { Watchdog } from "../../src/chat/watchdog.ts";
import { compose, type Personal } from "../../src/cli.ts";
import { homeDir } from "../../src/core/home.ts";
import { MobileDevices } from "../../src/core/mobile.ts";
import { Secrets } from "../../src/core/secrets.ts";
import { Settings } from "../../src/core/settings.ts";
import { UiLog } from "../../src/core/uilog.ts";
import type { Users } from "../../src/core/users.ts";
import type { MailboxKind } from "../../src/core/wire.ts";
import { Inbox } from "../../src/mail/inbox.ts";
import { type Mail, type MailChanges, MailSource } from "../../src/mail/source.ts";
import type { Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import type { Humans } from "../../src/orchestrator/ports.ts";
import { FeatureChats } from "../../src/orchestrator/store.ts";
import { NEVER_REFUSED } from "../../src/repo/checks.ts";
import { ChatBridge } from "../../src/server/chat_apps/chat_bridge.ts";
import { DiscordChat } from "../../src/server/chat_apps/discord_chat.ts";
import type { Hub } from "../../src/server/chat_apps/hub.ts";
import { type BotApi, TelegramChat } from "../../src/server/chat_apps/telegram_chat.ts";
import type { Call } from "../../src/server/commands/part.ts";
import type { EditorTools } from "../../src/server/editor/tools.ts";
import { isReadMethod, PROJECT_HEADER } from "../../src/server/http.ts";
import { LocalAccess } from "../../src/server/local_access.ts";
import type { Project } from "../../src/server/project.ts";
import type { Projects } from "../../src/server/projects.ts";
import type { App } from "../../src/server/server.ts";
import type { Answering } from "../../src/server/slips.ts";
import { Slots, sleep, untilAborted } from "../../src/std/aio.ts";
import { isRecord } from "../../src/std/values.ts";

const EMPTY_LONG_POLL_MS: number = 10;
const EVENTUALLY_TIMEOUT_MS: number = 5_000;
const EVENTUALLY_POLL_MS: number = 10;

const temporaryDirs: string[] = [];

function removeUnlessHeldOpen(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    process.emitWarning(`left for the system to clean: ${dir} (${String(error)})`);
  }
}

process.on("exit", () => temporaryDirs.forEach(removeUnlessHeldOpen));

export async function eventually(
  what: string | (() => string),
  condition: () => boolean | Promise<boolean>,
  timeoutMs: number = EVENTUALLY_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() >= deadline) {
      assert.fail(`${typeof what === "string" ? what : what()}: not within ${timeoutMs} ms`);
    }
    await sleep(EVENTUALLY_POLL_MS);
  }
}

export function temporaryFolder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "luxebots-"));
  temporaryDirs.push(dir);
  return dir;
}

export function writeBotFile(
  home: string,
  app: "telegram" | "discord" | "slack",
  saved: Record<string, unknown>,
): void {
  const { token, ...rest } = saved;
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, `${app}.json`), JSON.stringify(rest));
  if (typeof token !== "string" || token === "") return;
  const wordStartingWith = (prefix: string): string | undefined =>
    token.split(/\s+/).find((word) => word.startsWith(prefix));
  const tokens: Record<string, string | undefined> =
    app === "slack"
      ? {
          "slack.app_token": wordStartingWith("xapp-"),
          "slack.bot_token": wordStartingWith("xoxb-"),
        }
      : { [`${app}.token`]: token };
  Secrets.inHome(home).setAll(
    Object.fromEntries(
      Object.entries(tokens).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
  );
}

export function tmpSecrets(init: Record<string, string> = {}): Secrets {
  const secrets = Secrets.inHome(temporaryFolder());
  if (Object.keys(init).length > 0) secrets.setAll(init);
  return secrets;
}

export function homeWith(
  kinds: Partial<Record<MailboxKind, string>> | MailboxKind[],
  extra: object = {},
): string {
  const owners = Array.isArray(kinds) ? Object.fromEntries(kinds.map((kind) => [kind, ""])) : kinds;
  const mailboxes = Object.fromEntries(
    Object.entries(owners).map(([kind, owner]) => [kind, { client_id: "", tenant_id: "", owner }]),
  );
  const root = temporaryFolder();
  writeFileSync(path.join(root, "inbox.json"), JSON.stringify({ mailboxes, ...extra }), "utf-8");
  return root;
}

export async function withEnv<T>(
  variables: Record<string, string | undefined>,
  run: () => T | Promise<T>,
): Promise<T> {
  const before = new Map(Object.keys(variables).map((name) => [name, process.env[name]]));
  const apply = (name: string, value: string | undefined): void => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  for (const [name, value] of Object.entries(variables)) apply(name, value);
  try {
    return await run();
  } finally {
    for (const [name, value] of before) apply(name, value);
  }
}

interface Servable {
  handler: RequestListener;
  stop?(): Promise<void>;
}

function listeningPort(address: AddressInfo | string | null): number {
  assert.ok(typeof address === "object" && address !== null, "the server has no port");
  return address.port;
}

export interface TestServer {
  readonly url: string;
  close(): Promise<void>;
}

export async function startServer(app: Servable): Promise<TestServer> {
  const server = createServer(app.handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = listeningPort(server.address());
  return {
    url: `http://127.0.0.1:${port}`,
    async close(): Promise<void> {
      await app.stop?.();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export function postJson(url: string, body: object, key?: string): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key !== undefined) headers.authorization = `Bearer ${key}`;
  return fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
}

export async function scenario(label: string, steps: () => unknown): Promise<void> {
  try {
    await steps();
  } catch (error) {
    throw new Error(`scenario failed: ${label}`, { cause: error });
  }
}

export function freshHome(): void {
  process.env.LUXEBOTS_HOME = temporaryFolder();
}

export type Guard<T> = (value: unknown) => value is T;

export const isText = (value: unknown): value is string => typeof value === "string";
export const isNumber = (value: unknown): value is number => typeof value === "number";
export const isAnything = (_value: unknown): _value is unknown => true;

export function optional<T>(guard: Guard<T>): Guard<T | undefined> {
  return (value: unknown): value is T | undefined => value === undefined || guard(value);
}

export function listOf<T>(guard: Guard<T>): Guard<T[]> {
  return (value: unknown): value is T[] => Array.isArray(value) && value.every(guard);
}

export function shapeOf<T extends object>(fields: { [K in keyof T]-?: Guard<T[K]> }): Guard<T> {
  const entries = Object.entries<Guard<unknown>>(fields);
  return (value: unknown): value is T =>
    isRecord(value) && entries.every(([name, guard]) => guard(value[name]));
}

export function present<T>(value: T | undefined | null): T {
  assert.ok(value !== undefined && value !== null, "nothing where a value was expected");
  return value;
}

export function checked<T>(value: unknown, guard: Guard<T>): T {
  assert.ok(guard(value), `not the expected shape: ${JSON.stringify(value)}`);
  return value;
}

class OfflineClaudeCli extends ClaudeCli {
  constructor() {
    super({
      find: () => process.execPath,
      run: async (_bin: string, args: string[]) => {
        if (args[0] !== "--version") throw new Error("FakeAuth runs no claude");
        return { exitCode: 0, output: MIN_CLAUDE };
      },
      fetchFn: async () => new Response("", { status: 404 }),
    });
  }
}

export class FakeAuth extends ClaudeAuth {
  ok = true;

  constructor() {
    const isolatedDir = temporaryFolder();
    super(path.join(isolatedDir, "claude"), {
      secrets: Secrets.inHome(isolatedDir),
      cli: new OfflineClaudeCli(),
    });
  }

  holdKey(key: string): void {
    this.secrets.set("anthropic.api_key", key);
  }

  override async status(): Promise<Record<string, unknown>> {
    return { loggedIn: this.ok };
  }

  override async loggedIn(): Promise<boolean> {
    return this.ok;
  }
}

const SILENT_TELEGRAM_BOT: BotApi = {
  call: async (method: string) => {
    if (method === "getMe") return { username: "crewbot" };
    await sleep(EMPTY_LONG_POLL_MS);
    return [];
  },
  download: async () => new Uint8Array(),
};

export function offlineChatParts(brain: Brain): {
  inbox: (note: (text: string) => void) => Inbox;
  bots: (hub: Hub) => ChatBridge<string | number>[];
} {
  return {
    inbox: (note: (text: string) => void) => new Inbox(homeDir(), brain, note),
    bots: (hub: Hub) => [
      new TelegramChat(homeDir(), hub, { bot: () => SILENT_TELEGRAM_BOT }),
      new DiscordChat(homeDir(), hub),
    ],
  };
}

export interface PersonalApp {
  app: App;
  projects: Projects;
  project: Project;
  repo: string;
  mobile: MobileDevices | null;
}

export const OWNER_KEY: string = "the-key-of-the-computer-the-tests-run-on-0";

export function personalApp(
  dir: string,
  brain: Brain,
  options: Partial<Pick<Personal, "inbox" | "bots" | "git" | "mcp" | "mobile">> & {
    auth?: ClaudeAuth;
    secrets?: Secrets;
    repo?: string;
    clockPeriodSeconds?: number;
    editorTools?: EditorTools;
    models?: ModelInfo[];
    sendsRequestsAsWritten?: boolean;
    sendsNoKey?: boolean;
  } = {},
): PersonalApp {
  const auth = options.auth ?? new FakeAuth();
  flowsOn();
  const repo = options.repo ?? path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const secrets = options.secrets ?? Secrets.inHome(homeDir());
  const mobile =
    options.mobile !== undefined
      ? options.mobile
      : new MobileDevices({ file: path.join(homeDir(), "mobile.json"), secrets });
  const personal: Personal = {
    repo,
    inbox: options.inbox ?? null,
    bots: options.bots ?? null,
    git: options.git ?? null,
    mcp: options.mcp ?? null,
    mobile,
  };
  const { app, projects } = compose(
    {
      auth,
      brain,
      users: null,
      personal,
      editorTools: options.editorTools,
      secrets,
      access: new LocalAccess(OWNER_KEY),
      models: new ClaudeModels(auth, { ask: async () => options.models ?? [] }),
    },
    { period: options.clockPeriodSeconds },
  );
  const project = projects.projectOf("", "");
  project.trust.grant();
  approveWithoutAsking(project.settings);
  const keyed: App = options.sendsNoKey ? app : sendingTheKey(app);
  const served: App = options.sendsRequestsAsWritten ? keyed : behindAPage(keyed, projects);
  return { app: served, projects, project, repo, mobile };
}

function sendingTheKey(app: App): App {
  const handler = (request: IncomingMessage, response: ServerResponse): void => {
    request.headers.authorization ??= `Bearer ${OWNER_KEY}`;
    app.handler(request, response);
  };
  return { ...app, handler };
}

function behindAPage(app: App, projects: Projects): App {
  const handler = (request: IncomingMessage, response: ServerResponse): void => {
    if (!isReadMethod(request.method ?? "GET")) {
      request.headers[PROJECT_HEADER] ??= encodeURIComponent(projects.label(projects.shownTo("")));
    }
    app.handler(request, response);
  };
  return { ...app, handler };
}

export const WEB_OWNER_CALL: Call = { chat: "", kit: null, admin: true, via: "web" };

export function contextFor(brain: Brain, human: Humans, orchestrator: Orchestrator): Context {
  const sessions = new InMemorySessionStore();
  return new Context({
    sessions,
    log: new UiLog(),
    brain,
    human,
    background: orchestrator.background,
    where: () => process.cwd(),
  });
}

export function companyApp(
  users: Users,
  brain: Brain = new FakeBrain(),
  auth: ClaudeAuth = new FakeAuth(),
  options: { bots?: (hub: Hub) => ChatBridge<string | number>[]; secrets?: Secrets } = {},
): { app: App; projects: Projects } {
  flowsOn();
  return compose({
    auth,
    brain,
    users,
    personal: null,
    bots: options.bots,
    secrets: options.secrets,
  });
}

export function approveWithoutAsking(settings: Settings): Settings {
  if (settings.pickedApproval() === null) settings.setApproval("yolo");
  return settings;
}

interface LobbyDeps {
  settings: Settings;
  roster: Roster;
  memory: null;
}

export function flowsOn(
  settings: Settings = new Settings(path.join(homeDir(), "settings.json")),
): Settings {
  settings.setFlows(true);
  return settings;
}

export function lobbyDependencies(): LobbyDeps {
  return {
    settings: flowsOn(),
    roster: new Roster(),
    memory: null,
  };
}

export function answeringOf(
  orchestrator: Orchestrator,
  lobby: Lobby,
  human: ChatHumans,
): Answering {
  return {
    orch: orchestrator,
    lobby,
    changes: new Changes({
      databaseFile: ":memory:",
      stateDir: temporaryFolder(),
      repoDir: temporaryFolder(),
      host: human,
      refusal: NEVER_REFUSED,
    }),
    approvals: new Approvals(human),
    copies: null,
  };
}

export function newLobby(
  orchestrator: Orchestrator,
  brain: Brain,
  sessions: InMemorySessionStore,
  human: ChatHumans,
  options: Omit<
    LobbyOptions,
    "settings" | "conductor" | "slots" | "steering" | "watchdog" | "approvals" | "fleet" | "rewinds"
  > & { settings: Settings } & Partial<
      Pick<
        LobbyOptions,
        "conductor" | "slots" | "steering" | "watchdog" | "approvals" | "fleet" | "rewinds"
      >
    >,
): Lobby {
  const approvals = options.approvals ?? new Approvals(human);
  approveWithoutAsking(options.settings);
  return new Lobby(orchestrator, brain, sessions, human, orchestrator.background, {
    conductor: orchestrator.conductor,
    slots: new Slots(() => Number.POSITIVE_INFINITY),
    approvals,
    fleet: new Fleet(),
    rewinds: new Rewinds(),
    steering: new Steering(human, approvals),
    watchdog: new Watchdog(brain, sessions, orchestrator.background, options.settings),
    ...options,
  });
}

export function projectDependencies(): LobbyDeps & { links: FeatureChats } {
  return { ...lobbyDependencies(), links: new FeatureChats() };
}

export const noWait = (_ms: number, signal?: AbortSignal): Promise<void> =>
  untilAborted(Promise.resolve(), signal);

export class ScriptedMailSource extends MailSource {
  inbox: Mail[] = [];
  history: Record<string, Mail[]> = {};
  cursors: (string | null)[] = [];
  failureText = "";

  get fetches(): number {
    return this.cursors.length;
  }

  async changes(cursor: string | null): Promise<MailChanges> {
    this.cursors.push(cursor);
    if (this.failureText) throw new Error(this.failureText);
    const arrived = this.inbox;
    this.inbox = [];
    return { mails: arrived, cursor: `c${this.cursors.length}` };
  }

  async thread(thread: string): Promise<Mail[]> {
    return this.history[thread] ?? [];
  }
}

type FailKind = "poll" | "gateway" | "event" | "send" | "pump";

export interface NullBridgeOptions {
  readonly root: string;
  readonly hub: Hub;
  readonly name?: string;
  readonly reachText?: string;
  readonly secrets?: Secrets;
}

export class NullBridge extends ChatBridge<string> {
  protected readonly noBotHelp = "no bot";
  protected readonly startGreeting = null;
  protected readonly maxMessageChars: number = 4000;
  private readonly reachText: string;

  constructor({ root, hub, name = "fake", reachText = "", secrets }: NullBridgeOptions) {
    super(root, hub, name, secrets ?? Secrets.inHome(root), ["telegram.token"]);
    this.reachText = reachText;
  }
  protected override get reachSteps(): string {
    return this.reachText;
  }
  protected get connected(): boolean {
    return true;
  }
  protected async serve(): Promise<void> {}
  protected async sendText(_chat: string, _text: string): Promise<void> {}
  protected async showRunningTail(): Promise<void> {}
  protected async sendSlip(): Promise<void> {}
  protected reportChat(user: string): string {
    return `${this.name}:${user}`;
  }
  protected parseUser(text: string): string | null {
    return text || null;
  }
  protected async connect(): Promise<{ name: string; link: string }> {
    return { name: "bot", link: "" };
  }
  protected forgetClient(): void {}
  reportFailure(kind: FailKind, text: string): void {
    this.fail(kind, text);
  }
  override clearFailure(kind: FailKind): void {
    super.clearFailure(kind);
  }
  reportNote(kind: FailKind, text: string): void {
    this.recordRetryFailure(kind, text);
  }
  async hear(text: string): Promise<void> {
    await this.receive({
      user: "7",
      senderName: "Owner",
      chat: `${this.name}:9`,
      text,
      images: async () => [],
      reply: async () => {},
    });
  }
}

export function fakeHub(project: Project, command?: Hub["command"]): Hub {
  return {
    currentProject: () => project,
    projects: () => [project],
    command:
      command ??
      (async (target: Project, text: string, chat: string) =>
        target.channels.notify(chat, `ran ${text}`)),
    knownRepos: () => [project.repo],
    switchRepo: () => {},
    loggedIn: async () => true,
    changed: () => {},
  };
}

export function whenAborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => signal.addEventListener("abort", () => resolve()));
}
