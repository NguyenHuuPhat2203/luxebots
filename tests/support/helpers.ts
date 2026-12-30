import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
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
import { Secrets } from "../../src/core/secrets.ts";
import { Settings } from "../../src/core/settings.ts";
import { UiLog } from "../../src/core/uilog.ts";
import type { Users } from "../../src/core/users.ts";
import type { MailboxKind } from "../../src/core/wire.ts";
import { Inbox } from "../../src/mail/inbox.ts";
import { type Mail, MailSource } from "../../src/mail/source.ts";
import type { Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import type { Humans } from "../../src/orchestrator/ports.ts";
import { Links } from "../../src/orchestrator/store.ts";
import { ChatBridge } from "../../src/server/chat_apps/chat_bridge.ts";
import { DiscordChat } from "../../src/server/chat_apps/discord_chat.ts";
import type { Hub } from "../../src/server/chat_apps/hub.ts";
import { type BotApi, TelegramChat } from "../../src/server/chat_apps/telegram_chat.ts";
import type { Call } from "../../src/server/commands/part.ts";
import type { EditorTools } from "../../src/server/editor/tools.ts";
import type { Project } from "../../src/server/project.ts";
import type { Projects } from "../../src/server/projects.ts";
import type { App } from "../../src/server/server.ts";
import type { Answering } from "../../src/server/slips.ts";
import { Slots, sleep, untilAborted } from "../../src/std/aio.ts";

const made: string[] = [];

process.on("exit", () => {
  for (const dir of made) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // a file still held open (Windows): the OS temp cleaner gets it
    }
  }
});

/** A fresh temporary directory, removed when the process exits (pytest's `tmp_path`). */
export function tmpDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "luxebots-"));
  made.push(dir);
  return dir;
}

/**
 * A bot file as an older luxebots left it, `token` included, laid out as it is kept now: the file
 * without the token, and the token (Slack's two words, split by their prefix) in the home's store.
 */
export function writeBotFile(
  home: string,
  app: "telegram" | "discord" | "slack",
  saved: Record<string, unknown>,
): void {
  const { token, ...rest } = saved;
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, `${app}.json`), JSON.stringify(rest));
  if (typeof token !== "string" || token === "") return;
  const word = (prefix: string) => token.split(/\s+/).find((w) => w.startsWith(prefix));
  const tokens: Record<string, string | undefined> =
    app === "slack"
      ? { "slack.app_token": word("xapp-"), "slack.bot_token": word("xoxb-") }
      : { [`${app}.token`]: token };
  Secrets.in(home).setAll(
    Object.fromEntries(
      Object.entries(tokens).filter((e): e is [string, string] => e[1] !== undefined),
    ),
  );
}

/** A store of secrets in a fresh folder, with `init` (name -> value) already kept. */
export function tmpSecrets(init: Record<string, string> = {}): Secrets {
  const secrets = Secrets.in(tmpDir());
  if (Object.keys(init).length > 0) secrets.setAll(init);
  return secrets;
}

/** A home whose inbox.json has these mailboxes (their owners, or none) and what else `extra` says. */
export function homeWith(
  kinds: Partial<Record<MailboxKind, string>> | MailboxKind[],
  extra: object = {},
): string {
  const owners = Array.isArray(kinds) ? Object.fromEntries(kinds.map((k) => [k, ""])) : kinds;
  const mailboxes = Object.fromEntries(
    Object.entries(owners).map(([k, owner]) => [k, { client_id: "", tenant_id: "", owner }]),
  );
  const root = tmpDir();
  writeFileSync(path.join(root, "inbox.json"), JSON.stringify({ mailboxes, ...extra }), "utf-8");
  return root;
}

/** Run `fn` with env vars set (`undefined` unsets), then put them back (`monkeypatch.setenv`). */
export async function withEnv<T>(
  vars: Record<string, string | undefined>,
  fn: () => T | Promise<T>,
): Promise<T> {
  const before = new Map(Object.keys(vars).map((k) => [k, process.env[k]]));
  const apply = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  for (const [k, v] of Object.entries(vars)) apply(k, v);
  try {
    return await fn();
  } finally {
    for (const [k, v] of before) apply(k, v);
  }
}

/** What the tests need of an app from `createApp`: its request handler and its shutdown. */
interface Servable {
  handler: RequestListener;
  stop?(): Promise<void>;
}

/** The app on a free port of this machine (starlette's `TestClient`): call it with `fetch`. */
export async function startServer(app: Servable): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer(app.handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      await app.stop?.();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** A Claude Code recent enough for luxebots, never the machine's: it is not run, and nobody asks the network for a newer one. */
class OfflineClaudeCli extends ClaudeCli {
  constructor() {
    super({
      find: () => process.execPath,
      run: async (_bin, args) => {
        if (args[0] !== "--version") throw new Error("FakeAuth runs no claude");
        return { code: 0, output: MIN_CLAUDE };
      },
      fetchFn: async () => new Response("", { status: 404 }),
    });
  }
}

/** `ClaudeAuth` that is logged in (or not, with `ok = false`) and never runs `claude`. */
export class FakeAuth extends ClaudeAuth {
  ok = true;

  constructor() {
    // never the store or config dir of the folder the tests run in, and never the real `claude`
    // (a key set in the store makes the real auth sign the subscription out with it)
    const dir = tmpDir();
    super(path.join(dir, "claude"), {
      secrets: Secrets.in(dir),
      cli: new OfflineClaudeCli(),
    });
  }

  /** Keeps an API key in this auth's store, as `setApiKey` would (no provider check). */
  holdKey(key: string): void {
    this.secrets.set("anthropic.api_key", key);
  }

  override async status(): Promise<Record<string, unknown>> {
    return { loggedIn: this.ok };
  }

  /** Answers from `ok` at every call: the real one keeps its answer for 30 s. */
  override async loggedIn(): Promise<boolean> {
    return this.ok;
  }
}

/** A bot of the Telegram Bot API that answers from memory: `getMe` names it "crewbot". */
const SILENT_TELEGRAM_BOT: BotApi = {
  call: async (method) => {
    if (method === "getMe") return { username: "crewbot" };
    await sleep(10); // a long poll that comes back empty
    return [];
  },
  download: async () => new Uint8Array(),
};

/** A personal install's mailbox and chat bots: they dial nothing out. */
export function offlineChatParts(brain: Brain): {
  inbox: (note: (text: string) => void) => Inbox;
  bots: (hub: Hub) => ChatBridge<string | number>[];
} {
  return {
    inbox: (note) => new Inbox(homeDir(), brain, note),
    bots: (hub) => [
      new TelegramChat(homeDir(), hub, { bot: () => SILENT_TELEGRAM_BOT }),
      new DiscordChat(homeDir(), hub),
    ],
  };
}

/**
 * A personal install built through `compose`, the way the CLI builds one, over `repo` (default
 * `<dir>/repo`), which its human trusts as a repo they work in every day (a test of a repo
 * nobody trusted yet takes that back: `project.trust.set(false)`).
 */
export interface PersonalApp {
  app: App;
  projects: Projects;
  /** the default project */
  project: Project;
  repo: string;
}

export function personalApp(
  dir: string,
  brain: Brain,
  opts: Partial<Pick<Personal, "inbox" | "bots" | "git" | "mcp">> & {
    auth?: ClaudeAuth;
    /** the store the app is built over (default: the one in the test's home) */
    secrets?: Secrets;
    repo?: string;
    period?: number;
    editorTools?: EditorTools;
    /** the desktop app runs it (`--app`) */
    app?: boolean;
    /** what its Claude Code says it offers */
    models?: ModelInfo[];
  } = {},
): PersonalApp {
  const auth = opts.auth ?? new FakeAuth();
  flowsOn();
  const repo = opts.repo ?? path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const personal = {
    repo,
    inbox: opts.inbox ?? null,
    bots: opts.bots ?? null,
    git: opts.git ?? null,
    mcp: opts.mcp ?? null,
  };
  const { app, projects } = compose(
    {
      auth,
      brain,
      users: null,
      personal,
      editorTools: opts.editorTools,
      secrets: opts.secrets,
      app: opts.app,
      models: new ClaudeModels(auth, { ask: async () => opts.models ?? [] }),
    },
    { period: opts.period },
  );
  const project = projects.for("", "");
  project.trust.set(true);
  approveWithoutAsking(project.settings);
  return { app, projects, project, repo };
}

/** Where a command is typed in the web UI's default chat: the owner's, no editor tools. */
export const WEB_OWNER_CALL: Call = { chat: "", kit: null, admin: true, via: "web" };

/** A `Context` of its own (memory-only sessions and log) over `orch`'s background tasks. */
export function contextFor(brain: Brain, human: Humans, orch: Orchestrator): Context {
  return new Context(new InMemorySessionStore(), new UiLog(), brain, human, orch.background);
}

/** A company server for `users` built through `compose`, with no editor tools to lend and nothing on its disk. */
export function companyApp(
  users: Users,
  brain: Brain = new FakeBrain(),
  auth: ClaudeAuth = new FakeAuth(),
  opts: { bots?: (hub: Hub) => ChatBridge<string | number>[]; secrets?: Secrets } = {},
): { app: App; projects: Projects } {
  flowsOn();
  return compose({
    auth,
    brain,
    users,
    personal: null,
    bots: opts.bots,
    secrets: opts.secrets,
  });
}

/** Nobody is there to answer a slip, so nothing asks: a test of what is asked picks a mode of its own. */
export function approveWithoutAsking(settings: Settings): Settings {
  if (settings.pickedApproval() === null) settings.setApproval("yolo");
  return settings;
}

/** What a `Lobby` is given beside its brain: this home's default `Settings` and `Roster`, no memory. */
interface LobbyDeps {
  settings: Settings;
  roster: Roster;
  memory: null;
}

/** Turns the gated feature flow on (it is off by default) in `settings`: a test that runs a feature starts here. */
export function flowsOn(
  settings: Settings = new Settings(path.join(homeDir(), "settings.json")),
): Settings {
  settings.setFlows(true);
  return settings;
}

export function lobbyDeps(): LobbyDeps {
  return {
    settings: flowsOn(),
    roster: new Roster(),
    memory: null,
  };
}

/** What the answer funnel needs, for a lobby built by hand: its own `Changes` and `Approvals`. */
export function answeringOf(orch: Orchestrator, lobby: Lobby, human: ChatHumans): Answering {
  return {
    orch,
    lobby,
    changes: new Changes(":memory:", tmpDir(), tmpDir(), human),
    approvals: new Approvals(human),
    copies: null,
  };
}

/**
 * A `Lobby` as the composition root builds one, with a `Steering` and a `Watchdog` of its own
 * and the orchestrator's conductor unless `opts` bring theirs (`lobbyDeps()` or a literal).
 */
export function newLobby(
  orch: Orchestrator,
  brain: Brain,
  sessions: InMemorySessionStore,
  human: ChatHumans,
  opts: Omit<
    LobbyOptions,
    "settings" | "conductor" | "slots" | "steering" | "watchdog" | "approvals" | "fleet" | "rewinds"
  > & { settings: Settings } & Partial<
      Pick<
        LobbyOptions,
        "conductor" | "slots" | "steering" | "watchdog" | "approvals" | "fleet" | "rewinds"
      >
    >,
): Lobby {
  const approvals = opts.approvals ?? new Approvals(human);
  approveWithoutAsking(opts.settings);
  return new Lobby(orch, brain, sessions, human, orch.background, {
    conductor: orch.conductor,
    slots: new Slots(() => Number.POSITIVE_INFINITY),
    approvals,
    fleet: new Fleet(),
    rewinds: new Rewinds(),
    steering: new Steering(human, approvals),
    watchdog: new Watchdog(brain, sessions, orch.background, opts.settings),
    ...opts,
  });
}

/** What a project built by hand shares between its `Orchestrator`, `Lobby` and `Project`: `lobbyDeps` and a `Links`. */
export function projectDeps(): LobbyDeps & { links: Links } {
  return { ...lobbyDeps(), links: new Links() };
}

/** A `sleep` that does not wait (but still stops at an abort): the orchestrator's retry back-off in a test. */
export const noWait = (_ms: number, signal?: AbortSignal): Promise<void> =>
  untilAborted(Promise.resolve(), signal);

/** A mailbox that brings what it is given, or fails when told to. */
export class ScriptedMailSource extends MailSource {
  /** what the next fetch brings */
  inbox: Mail[] = [];
  /** whole conversations as the mailbox knows them (older mails, other folders) */
  history: Record<string, Mail[]> = {};
  /** the cursor of each fetch so far */
  cursors: (string | null)[] = [];
  /** a fetch fails with this text while it is set */
  fails = "";

  get fetches(): number {
    return this.cursors.length;
  }

  async changes(cursor: string | null): Promise<[Mail[], string]> {
    this.cursors.push(cursor);
    if (this.fails) throw new Error(this.fails);
    const out = this.inbox;
    this.inbox = [];
    return [out, `c${this.cursors.length}`];
  }

  async thread(thread: string): Promise<Mail[]> {
    return this.history[thread] ?? [];
  }
}

type FailKind = "poll" | "gateway" | "event" | "send" | "pump";

/**
 * A chat app whose transport does nothing: the base class does all the rest. `reachText` is the
 * steps to reach the bot, when a test needs some.
 */
export class NullBridge extends ChatBridge<string> {
  protected readonly noBot = "no bot";
  protected readonly hello = null;
  protected readonly limit: number = 4000;
  private readonly reachText: string;

  /** The stand-in keeps its token under the name of a known app: the store takes no other. */
  constructor(root: string, hub: Hub, name = "fake", reachText = "", secrets = Secrets.in(root)) {
    super(root, hub, name, secrets, ["telegram.token"]);
    this.reachText = reachText;
  }
  protected override get reach(): string {
    return this.reachText;
  }
  protected get connected(): boolean {
    return true;
  }
  protected async serve(): Promise<void> {}
  protected async sendText(_chat: string, _text: string): Promise<void> {}
  protected async writing(): Promise<void> {}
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
  protected drop(): void {}
  /** What a transport does when something fails. */
  failing(kind: FailKind, text: string): void {
    this.fail(kind, text);
  }
  clearing(kind: FailKind): void {
    this.clear(kind);
  }
  noting(kind: FailKind, text: string): void {
    this.note(kind, text);
  }
  /** One message of the owner (user 7), as a transport would hand it to `receive`. */
  async hear(text: string): Promise<void> {
    await this.receive({
      user: "7",
      who: "Owner",
      chat: `${this.name}:9`,
      text,
      images: async () => [],
      reply: async () => {},
    });
  }
}
