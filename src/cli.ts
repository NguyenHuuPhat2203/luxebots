/**
 * Run: luxebots [--port 8765]   (or: node src/cli.ts)
 *
 * The default project is `workspaces/` under the folder luxebots starts in (made if missing);
 * an editor talking to /v1/chat/completions gets a project for the workspace it names instead.
 * Harness state never lives there: see `home` (<install>/.luxebots, override LUXEBOTS_HOME).
 * Log in once from the chat box with /login.
 *
 * Credentials: every key and token luxebots keeps is in `<home>/secrets.json` (`core/secrets.ts`);
 * `luxebots secret list|set <name>|drop <name>` reads and changes it, with or without a server
 * running (the server looks at the file on its clock). Older places are moved into it at each start.
 *
 * Company server: `luxebots serve [--port 8765]` runs for many people behind a reverse proxy,
 * each with a personal key from `luxebots user add <name> [--admin]` (also `user remove <name>`,
 * `user list`). Nothing of theirs is on the server: agents work through the tools their VS Code
 * lends, and never get a tool that touches the server's disk.
 */
import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { AntigravityBrain, googleRoute } from "./brains/antigravity.ts";
import { ClaudeAuth } from "./brains/auth.ts";
import { type Brain, ByModel } from "./brains/brain.ts";
import { ClaudeBrain } from "./brains/claude.ts";
import { CodexBrain, openaiRoute } from "./brains/codex.ts";
import { Meter, Metered } from "./brains/meter.ts";
import { asEffort, EFFORTS } from "./core/domain.ts";
import { GitConfig } from "./core/git_config.ts";
import { home, sealHome } from "./core/home.ts";
import { McpConfig } from "./core/mcp.ts";
import { MobileDevices } from "./core/mobile.ts";
import { luxebotsView, ownRelease, VERSION } from "./core/release.ts";
import { Secrets } from "./core/secrets.ts";
import { migrateSecrets } from "./core/secrets_migration.ts";
import { PARALLEL, type RemoteConfig, Settings, validRemoteOrigin } from "./core/settings.ts";
import { Users } from "./core/users.ts";
import type { LuxebotsView } from "./core/wire.ts";
import { INBOX_CHAT, Inbox } from "./mail/inbox.ts";
import { Slots, timeout } from "./std/aio.ts";
import { errorText, resolveReal, ValueError } from "./std/compat.ts";
import { openBrowser } from "./std/proc.ts";
import type { ChatBridge } from "./ui/chat_apps/chat_bridge.ts";
import { DiscordChat } from "./ui/chat_apps/discord_chat.ts";
import type { Hub } from "./ui/chat_apps/hub.ts";
import { SlackChat } from "./ui/chat_apps/slack_chat.ts";
import { TelegramChat } from "./ui/chat_apps/telegram_chat.ts";
import { EditorEndpoint } from "./ui/editor/chat.ts";
import { EDITOR_TOOLS, type EditorTools, NO_TOOLS } from "./ui/editor/tools.ts";
import type { RemotePolicy } from "./ui/http.ts";
import type { Shared } from "./ui/project.ts";
import { Projects } from "./ui/projects.ts";
import { type App, type AppOptions, createApp } from "./ui/server.ts";
import {
  ClaimError,
  claimHome,
  dropRecord,
  holder,
  liveRecord,
  type ServerRecord,
} from "./ui/server_record.ts";
import { runChat } from "./ui/tui/chat.ts";
import { ApiError, Client } from "./ui/tui/client.ts";
import type { Terminal, TerminalInput } from "./ui/tui/screen.ts";

const USAGE =
  "usage: luxebots [-h] [--version] [--port PORT] [--host ADDR] [--remote ORIGIN]... [--open] {serve,user,secret,chat} ...\n" +
  "       luxebots serve [--port PORT] [--host ADDR]\n" +
  "       luxebots user {add,remove,list} [name] [--admin]\n" +
  "       luxebots secret {list,set,drop} [name] [--no-check]\n" +
  "       luxebots chat [--port PORT] [--continue] [--model MODEL] [--effort EFFORT] [-p TEXT]";

/** Wrong arguments: `main` prints the usage and the message, and exits 2 (argparse's `ap.error`). */
class UsageError extends Error {}

/** A personal install: its default repo, and the mailbox and chat apps if it has them. */
export interface Personal {
  readonly repo: string;
  /** makes the mailbox, which posts its notes to `note` and runs on `brain`; null: none */
  readonly inbox: ((note: (text: string) => void, brain: Brain) => Inbox) | null;
  /** makes the chat apps, which talk back to the app through `hub`; null: none */
  readonly bots: ((hub: Hub) => ChatBridge<string | number>[]) | null;
  /** the owner's git hosts (`<home>/git.json`); null: a terminal chat's own app has none */
  readonly git: GitConfig | null;
  /** the owner's MCP servers for the agents (`<home>/mcp.json`); null: none here (tests) */
  readonly mcp: McpConfig | null;
  /** paired mobile devices (`<home>/mobile.json`); null: none (company server or terminal chat) */
  readonly mobile?: MobileDevices | null;
}

/** What a process is made of: its identity, its brain, and a personal install's or a company server's own. */
interface Parts {
  readonly auth: ClaudeAuth;
  readonly brain: Brain;
  /** company server: who may use it (null: a personal install) */
  readonly users: Users | null;
  /** personal install (null: a company server, which never has a mailbox) */
  readonly personal: Personal | null;
  /** Optional chat bots for a company server (e.g. a shared Slack bot); overrides `personal.bots` when set. */
  readonly bots?: (hub: Hub) => ChatBridge<string | number>[];
  /** What an editor lends the agents (`LUXEBOTS_EDITOR_TOOLS`); default mcp */
  readonly editorTools?: EditorTools;
  /** the home's credentials, the one instance every consumer shares; default: the store of `home()` */
  readonly secrets?: Secrets;
  /** whether a newer luxebots is out; default: nobody asks */
  readonly luxebots?: () => LuxebotsView;
  /** the desktop app runs it (`--app`); default: no */
  readonly app?: boolean;
  /** extra browser origins allowed for remote mobile access (`--remote`), combined with `settings.json` */
  readonly remoteOrigins?: readonly string[];
}

/** Combine persisted `settings.json` remote config with optional `--remote` CLI origins. */
function effectiveRemote(saved: RemoteConfig, extra: readonly string[]): RemoteConfig {
  if (extra.length === 0) return saved;
  return { on: true, origins: [...new Set([...(saved.on ? saved.origins : []), ...extra])] };
}

/**
 * Builds everything the whole process shares and wires it: the registry of projects, the
 * mailbox and the chat apps, the editor endpoint, the hub the bots talk back through.
 * Two cycles stay as closures: the mailbox and the hub reach the projects, and the
 * projects reach the editor endpoint, only once they are called.
 */
export function compose(
  parts: Parts,
  opts: Pick<AppOptions, "period" | "light" | "remote"> = {},
): { app: App; projects: Projects } {
  const { auth, users, personal, editorTools } = parts;
  const settings = new Settings(path.join(home(), "settings.json"));
  const meter = new Meter({
    file: path.join(home(), "spend.json"),
    daily: () => settings.dailyLimit(),
  });
  const brain = new Metered(parts.brain, meter);
  const secrets = parts.secrets ?? Secrets.in(home());
  const nothing = users ? NO_TOOLS : null; // what agents get when no editor lends tools
  let projects: Projects;
  const hub: Hub = {
    current: (user = "") => projects.current(user),
    projects: () => projects.all(),
    // only the bridges call this: text typed in an app, not the web composer's
    command: async (p, text, chat, opts) => {
      await p.commands.run(text, { chat, kit: nothing, admin: opts?.admin ?? true, via: "app" });
    },
    known: (user = "") => projects.known(user),
    switch: (ws, user = "") => projects.use(projects.for(user, ws)),
    loggedIn: () => auth.loggedIn(),
    changed: () =>
      projects.connectionsChanged(
        (name) => users?.all().some((u) => u.name === name && u.admin) ?? false,
      ),
    ...(users
      ? {
          user: (name: string) => users.all().find((u) => u.name === name) ?? null,
          nothing: NO_TOOLS,
        }
      : {}),
  };
  const inbox =
    personal?.inbox?.((text) => projects.current("").channels.alert(INBOX_CHAT, text), brain) ??
    null;
  const git = personal?.git ?? null;
  const mcp = personal?.mcp ?? null;
  const mobile = personal?.mobile ?? null;
  const extra = parts.remoteOrigins ?? [];
  const remote: RemotePolicy = opts.remote ?? (() => effectiveRemote(settings.remote(), extra));
  const luxebots = parts.luxebots ?? (() => luxebotsView());
  const botFactory = parts.bots ?? personal?.bots ?? null;
  const apps = new Map((botFactory?.(hub) ?? []).map((b) => [b.name, b] as const));
  // a company server serves many people: no limit of its own until its admin sets one
  const most = users ? Number.POSITIVE_INFINITY : PARALLEL;
  const shared: Shared = {
    auth,
    inbox,
    git,
    mcp,
    mobile,
    remotePolicy: users ? undefined : remote,
    secrets,
    apps,
    nothing,
    editorKit: (chat) => editor.kit(chat),
    slots: new Slots(() => settings.parallel() ?? most),
    meter,
    luxebots,
  };
  projects = new Projects(brain, shared, personal?.repo ?? null);
  const editor = new EditorEndpoint(
    { projects, loggedIn: () => auth.loggedIn(), nothing },
    { tools: editorTools ?? "mcp" },
  );
  if (personal) projects.for("", ""); // the default project exists from the start
  const shell = { nothing, meter, luxebots, app: parts.app ?? false };
  const server = { projects, auth, inbox, git, mcp, mobile, secrets, apps, ...shell };
  const app = createApp(server, editor, {
    ...opts,
    ...(users ? { users } : { remote }),
  });
  return { app, projects };
}

/**
 * `LUXEBOTS_EDITOR_TOOLS` as a mode (unset or empty: the endpoint's default, `mcp`). A word that
 * is no mode is a usage error: it must not pass for `wrap`. Exported for its test only.
 */
export function editorToolsOf(value: string | undefined): EditorTools | undefined {
  if (value === undefined || value === "") return undefined;
  const mode = EDITOR_TOOLS.find((m) => m === value);
  if (mode === undefined) {
    const choices = EDITOR_TOOLS.map((m) => `'${m}'`).join(", ");
    throw new UsageError(
      `LUXEBOTS_EDITOR_TOOLS: invalid choice: '${value}' (choose from ${choices})`,
    );
  }
  return mode;
}

/** The identity every `luxebots` shares: where its state is, who it signs in as, and where the cost of its sessions is kept. */
function identity(secrets: Secrets) {
  const root = home();
  return {
    root,
    auth: new ClaudeAuth(path.join(root, "claude"), { secrets }),
    ledger: path.join(root, "session_costs.json"),
  };
}

/** What a personal install (and a terminal chat's app) is made of: its identity, its MCP servers, and Claude with the roles that only read going to Codex or Antigravity. */
function personalBase(secrets: Secrets) {
  const { root, auth, ledger } = identity(secrets);
  const mcp = new McpConfig(path.join(root, "mcp.json"), secrets);
  const claude = new ClaudeBrain({ env: () => auth.runEnv(), cli: auth.cli, ledger, mcp });
  const brain = new ByModel(claude, [
    openaiRoute(new CodexBrain(secrets)),
    googleRoute(new AntigravityBrain(root, secrets)),
  ]);
  return { root, auth, mcp, brain };
}

/** `LUXEBOTS_EDITOR_TOOLS`, read once for every request; `compose` defaults it. */
const editorToolsFromEnv = () => editorToolsOf(process.env.LUXEBOTS_EDITOR_TOOLS);

/** `luxebots serve`: a company server, whose chat bot (if any) is Slack's. */
function serverParts(users: Users, secrets: Secrets): Parts {
  const { root, auth, ledger } = identity(secrets);
  // No OpenAI and no Google: their CLIs would read this machine's disk, on the owner's sign-in.
  const claude = new ClaudeBrain({
    env: () => auth.runEnv(),
    cli: auth.cli,
    disk: false,
    ledger,
  });
  const brain = new ByModel(claude, [openaiRoute(null), googleRoute(null)]);
  const bots = (hub: Hub) => [new SlackChat(root, hub, { secrets })];
  return {
    auth,
    brain,
    users,
    personal: null,
    bots,
    editorTools: editorToolsFromEnv(),
    secrets,
    luxebots: ownRelease(),
  };
}

/** A terminal chat's app: the folder it runs in, and no mailbox or chat app. */
function chatParts(secrets: Secrets, repo: string): Parts {
  const { auth, mcp, brain } = personalBase(secrets);
  return {
    auth,
    brain,
    users: null,
    personal: { repo, inbox: null, bots: null, git: null, mcp, mobile: null },
    editorTools: editorToolsFromEnv(),
    secrets,
  };
}

/** The default `luxebots`: a personal install over `workspaces/`, with its mailbox and chat apps. */
function personalParts(secrets: Secrets): Parts {
  const { root, auth, mcp, brain } = personalBase(secrets);
  const repo = path.join(process.cwd(), "workspaces");
  mkdirSync(repo, { recursive: true });
  // another app is one more bridge in this list
  const bots = (hub: Hub) => [
    new TelegramChat(root, hub, { secrets }),
    new DiscordChat(root, hub, { secrets }),
    new SlackChat(root, hub, { secrets }),
  ];
  const personal = {
    repo,
    inbox: (note: (text: string) => void, metered: Brain) =>
      new Inbox(root, metered, note, { secrets }),
    bots,
    git: new GitConfig(path.join(root, "git.json"), { secrets }),
    mcp,
    mobile: new MobileDevices({ file: path.join(root, "mobile.json"), secrets }),
  };
  return {
    auth,
    brain,
    users: null,
    personal,
    editorTools: editorToolsFromEnv(),
    secrets,
    luxebots: ownRelease(),
  };
}

/** `luxebots user ...`: what it prints. */
function runUser(
  users: Users,
  action: string | undefined,
  name: string | undefined,
  admin: boolean,
): string {
  if (action === undefined || !["add", "remove", "list"].includes(action)) {
    throw new UsageError(
      `argument action: invalid choice: '${action ?? ""}' (choose from 'add', 'remove', 'list')`,
    );
  }
  if (action === "list") {
    return users
      .all()
      .map((u) => `${u.name}${u.admin ? " (admin)" : ""}`)
      .join("\n");
  }
  if (!name) throw new UsageError(`user ${action} needs a name`);
  if (action === "remove") return users.remove(name) ? "removed" : `no user ${name}`;
  try {
    const key = users.add(name, admin);
    return `${name}: ${key}\nShown once. It goes in \`apiKey\` of their VS Code model.`;
  } catch (e) {
    if (e instanceof ValueError) throw new UsageError(e.message);
    throw e;
  }
}

/** What `luxebots secret` talks through: the store, and where the value comes from and the lines go. */
export interface SecretDeps {
  secrets: Secrets;
  input: Readable & Partial<Pick<NodeJS.ReadStream, "isTTY" | "setRawMode">>;
  out: Writable;
  err: Writable;
}

/** One line from a terminal without echoing it: what a key is typed in. */
function promptHidden(input: SecretDeps["input"], err: Writable, label: string): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  let value = "";
  err.write(`${label}: `);
  input.setRawMode?.(true);
  input.resume();
  input.setEncoding("utf-8");
  const done = () => {
    input.setRawMode?.(false);
    input.pause();
    input.off("data", onData);
    err.write("\n");
  };
  const onData = (chunk: string) => {
    for (const ch of chunk) {
      if (ch === "\r" || ch === "\n") {
        done();
        return resolve(value);
      }
      if (ch === "\u0003") {
        done();
        return reject(new Error("cancelled"));
      }
      value = ch === "\u007f" || ch === "\b" ? value.slice(0, -1) : value + ch;
    }
  };
  input.on("data", onData);
  return promise;
}

/**
 * `luxebots secret list|set <name>|drop <name>`: its exit code. The value of `set` comes from
 * stdin, never from the arguments (a hidden prompt on a terminal); a known name is checked the
 * way the web UI checks it unless `noCheck`. No line it writes holds a value.
 */
export async function runSecret(
  action: string | undefined,
  name: string | undefined,
  noCheck: boolean,
  d: SecretDeps,
): Promise<number> {
  if (action === undefined || !["list", "set", "drop"].includes(action)) {
    throw new UsageError(
      `argument action: invalid choice: '${action ?? ""}' (choose from 'list', 'set', 'drop')`,
    );
  }
  if (action === "list") {
    const rows = d.secrets.list();
    const width = Math.max(...rows.map((r) => r.name.length));
    for (const r of rows) {
      const state = r.needs_reset
        ? "needs to be set again"
        : r.set
          ? `set, updated ${r.updated_at || "-"}, verified ${r.verified_at ?? "-"}`
          : "not set";
      d.out.write(`${r.name.padEnd(width)}  ${r.label}: ${state}\n`);
    }
    return 0;
  }
  if (!name) throw new UsageError(`secret ${action} needs a name`);
  if (action === "drop") {
    d.out.write(d.secrets.drop(name) ? `${name} dropped\n` : `${name} was not set\n`);
    return 0;
  }
  try {
    d.secrets.known(name);
  } catch (e) {
    throw new UsageError(errorText(e));
  }
  try {
    const value = d.input.isTTY ? await promptHidden(d.input, d.err, name) : await readAll(d.input);
    await d.secrets.put(name, value.trim(), { check: !noCheck });
  } catch (e) {
    d.err.write(`luxebots: ${errorText(e)}\n`);
    return 1;
  }
  const verified = d.secrets.list().find((r) => r.name === name)?.verified_at;
  d.out.write(`${name} set${verified ? " (checked)" : ""}\n`);
  return 0;
}

/** The port the server listens on unless told otherwise. */
const DEFAULT_PORT = 8765;

/** The address the server binds to unless told otherwise. */
const DEFAULT_HOST = "127.0.0.1";

/**
 * Listen on `port` (it rejects when the port is taken), claim the home (`HomeTaken` when a
 * live record names another process), and only then start the app's lifespan: a process that
 * loses the claim has picked up no work. Once it listens, the home's record says this process
 * holds the app, until the server closes. A request that comes before `start` is answered: its
 * project is built when asked for, and `start` leaves a built one as it is.
 */
async function bind(
  app: App,
  port: number,
  kind: ServerRecord["kind"],
  host = DEFAULT_HOST,
): Promise<Server> {
  const server = createServer(app.handler);
  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  server.listen(port, host, listening.resolve);
  await listening.promise;
  const at = server.address();
  const { pid } = process;
  const end = async () => {
    server.close();
    server.closeAllConnections();
    await app.stop(); // what a request started meanwhile
  };
  try {
    await claimHome({ pid, port: typeof at === "object" && at ? at.port : port, kind });
  } catch (e) {
    // a live record names another process: it keeps the home, this app was one too many
    await end();
    throw e;
  }
  const drop = () => dropRecord(pid);
  process.once("exit", drop);
  server.once("close", () => {
    process.off("exit", drop);
    drop();
  });
  try {
    await app.start();
  } catch (e) {
    await end();
    throw e;
  }
  return server;
}

/** End the process with `code` once stdout and stderr are flushed: exit() runs the SDK's exit handler, which kills its child `claude` processes. */
async function flushAndExit(code: number): Promise<never> {
  for (const out of [process.stdout, process.stderr]) {
    const flushed = Promise.withResolvers<void>();
    out.write("", () => flushed.resolve());
    await flushed.promise;
  }
  return process.exit(code);
}

/**
 * On SIGINT, SIGTERM and SIGHUP: run `stop`, then end the process with `code`. Answers the
 * function that takes the handlers off. exit() runs the SDK's exit handler, which kills its child
 * `claude` processes.
 */
function onSignals(stop: () => Promise<void>, code: number): () => void {
  let leaving = false;
  const leave = () => {
    if (leaving) return;
    leaving = true;
    void stop().then(() => process.exit(code));
  };
  const names = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const name of names) process.on(name, leave);
  return () => {
    for (const name of names) process.off(name, leave);
  };
}

/** `bind` as the server, and the signals stop both and end the process. */
async function listen(app: App, port: number, host = DEFAULT_HOST): Promise<Server> {
  const server = await bind(app, port, "server", host);
  onSignals(async () => {
    await shutdown(server, () => app.stop());
    dropRecord(process.pid);
  }, 0);
  return server;
}

/** What `luxebots chat` talks through: a terminal, and the app to build when nothing answers. */
export interface ChatDeps {
  input: TerminalInput;
  output: Terminal;
  err: Writable;
  env: NodeJS.ProcessEnv;
  /** the folder the chat works in */
  cwd: string;
  /** builds the app this process runs when no one does: the real light one, or a test's */
  build: () => App;
  /** the port to use when none is named and the home's record has no live app (default 8765) */
  fallbackPort?: number;
}

export interface ChatArgs {
  /** the port to use; undefined: where the home's record says the app is, else the default */
  port?: number;
  resume: boolean;
  model?: string;
  effort?: string;
  /** print mode: this message, one turn, then exit */
  print?: string;
}

/** Whether luxebots is on `port`: null when it is; else why not (an `ApiError`: something answers; any other error: nothing does). */
async function look(port: number, repo: string): Promise<unknown> {
  try {
    const status = await new Client(`http://127.0.0.1:${port}`, repo).status();
    return typeof status?.repo === "string" ? null : new ApiError(0, "not luxebots");
  } catch (e) {
    return e;
  }
}

/**
 * The port to go to when the one this chat could not listen on is taken: the live record's (a
 * chat that started at the same moment, or the server), or `port` itself when luxebots answers
 * there (a server older than the record). Null: it is taken by something else.
 */
async function rival(port: number, named: boolean, repo: string): Promise<number | null> {
  const end = Date.now() + 3000;
  do {
    const live = named ? null : await liveRecord();
    if (live) return live.port;
    const seen = await look(port, repo);
    if (seen === null) return port;
    if (seen instanceof ApiError) return null;
    await sleep(100);
  } while (Date.now() < end);
  return null;
}

/**
 * `luxebots chat`: a terminal chat on the app of this home. Without a port it goes where the
 * home's record says the app runs; with none live, or when nothing answers on the port, this
 * process builds the light app and listens on it (and records it), and stops it on exit, with
 * the turns and runs its requests started (`App.stop`). A
 * company server (401) is not supported: a terminal has no personal key to send. Its exit code.
 */
export async function chat(a: ChatArgs, d: ChatDeps): Promise<number> {
  const repo = resolveReal(d.cwd);
  let port = a.port ?? (await liveRecord())?.port ?? d.fallbackPort ?? DEFAULT_PORT;
  let found = await look(port, repo);
  let own: { app: App; server: Server } | null = null;
  if (found !== null && !(found instanceof ApiError)) {
    // nothing answers where it was told to look: but a live app of this home is elsewhere
    const elsewhere = a.port === undefined ? null : await liveRecord();
    if (elsewhere !== null && elsewhere.port !== a.port) {
      d.err.write(`luxebots chat: this home is served on port ${elsewhere.port}: drop --port\n`);
      return 1;
    }
    // nothing answers: this process is the server
    const sealed = sealHome();
    if (sealed) d.err.write(`luxebots chat: ${sealed}\n`);
    const app = d.build();
    try {
      own = { app, server: await bind(app, port, "chat") };
      found = null;
      d.err.write(`luxebots chat: nothing answered on port ${port}: the app runs here\n`);
    } catch (err) {
      // another chat may have started at the same moment, or an older server holds the port
      const other = await rival(port, a.port !== undefined, repo);
      if (other === null) {
        d.err.write(`luxebots chat: cannot listen on port ${port}: ${errorText(err)}\n`);
        return 1;
      }
      port = other;
      found = await look(port, repo);
    }
  }
  if (found !== null) {
    d.err.write(
      found instanceof ApiError && found.status === 401
        ? `luxebots chat: port ${port} is a company server, which is not supported yet\n`
        : found instanceof ApiError
          ? `luxebots chat: port ${port} is not a luxebots server (${found.message})\n`
          : `luxebots chat: cannot reach port ${port}: ${errorText(found)}\n`,
    );
    return 1;
  }
  const mine = own;
  const stopServer = async () => {
    if (!mine) return;
    await shutdown(mine.server, () => mine.app.stop());
    dropRecord(process.pid); // not left to the close event, which comes later
  };
  const offSignals = onSignals(stopServer, 130);
  try {
    return await runChat({
      client: new Client(`http://127.0.0.1:${port}`, repo),
      input: d.input,
      output: d.output,
      err: d.err,
      env: d.env,
      model: a.model,
      effort: a.effort,
      resume: a.resume,
      print: a.print,
    });
  } finally {
    offSignals();
    await stopServer();
  }
}

/** The app a terminal chat runs when none runs: the light one, over the folder the chat works in. */
export function chatApp(cwd: string): { app: App; projects: Projects } {
  return compose(chatParts(Secrets.in(home()), cwd), { light: true });
}

/** All of `stream`, as text. */
async function readAll(stream: Readable): Promise<string> {
  let text = "";
  for await (const chunk of stream.setEncoding("utf-8")) text += chunk;
  return text;
}

/** The arguments as `parseArgs` reads them; what it refuses is a usage error. */
function parse(argv: string[]) {
  try {
    return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (e) {
    throw new UsageError(errorText(e));
  }
}

/** The home's store, once what older versions kept elsewhere is in it; what the migration reports goes to stderr. */
async function moved(): Promise<Secrets> {
  const root = home();
  const secrets = Secrets.in(root);
  await migrateSecrets(root, secrets);
  return secrets;
}

type Values = ReturnType<typeof parse>["values"];

/** `luxebots chat`: the terminal chat, on this home's app or one it builds. */
async function chatCommand(values: Values, port: number): Promise<number> {
  const effort = values.effort;
  if (effort !== undefined && asEffort(effort) === null) {
    const choices = EFFORTS.map((e) => `'${e}'`).join(", ");
    throw new UsageError(`argument --effort: invalid choice: '${effort}' (choose from ${choices})`);
  }
  let owned = false;
  const code = await chat(
    {
      port: values.port === undefined ? undefined : port,
      resume: values.continue,
      model: values.model,
      effort,
      print: values.print ?? (process.stdin.isTTY ? undefined : await readAll(process.stdin)),
    },
    {
      input: process.stdin,
      output: process.stdout,
      err: process.stderr,
      env: process.env,
      cwd: process.cwd(),
      build: () => {
        owned = true;
        return chatApp(process.cwd()).app;
      },
    },
  );
  // The app stopped its runs, but a child process of one may outlive that: end the process as
  // the signal path does, once what was written is out.
  if (owned) await flushAndExit(code);
  return code;
}

/** Brackets raw IPv6 literals when formatting a host into an `http://` URL. */
export function formatHost(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

/**
 * `luxebots` and `luxebots serve`: the app of this home (`build` makes what it is made of, once
 * nobody else serves the home), until a signal ends it. `open`: the page is opened in the
 * browser once it listens, or at once when this home's app already runs.
 */
async function serve(
  build: () => Parts,
  port: number,
  open: boolean,
  host = DEFAULT_HOST,
): Promise<number> {
  const live = await liveRecord();
  if (live && open) {
    openBrowser(`http://127.0.0.1:${live.port}`);
    return 0;
  }
  if (live) {
    console.error(`luxebots: this home is already served by ${holder(live)}`);
    return 1;
  }
  const sealed = sealHome();
  if (sealed) console.error(`luxebots: ${sealed}`);
  const parts = build();
  const { app } = compose(parts);
  const root = home();
  const browserHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const shownHost = formatHost(host);
  console.log(
    parts.personal
      ? `repo ${resolveReal(parts.personal.repo)}\nhome ${root}\nhttp://${shownHost}:${port}`
      : `company server\nhome ${root}\nhttp://${shownHost}:${port}`,
  );
  if (parts.personal !== null) {
    const active = effectiveRemote(
      new Settings(path.join(root, "settings.json")).remote(),
      parts.remoteOrigins ?? [],
    );
    if (active.on) {
      console.error(
        `luxebots: remote mobile access is ON for origins [${active.origins.join(", ")}] ` +
          "(E2E encrypted on /api/mobile/*; local routes remain loopback-only)",
      );
    }
  }
  try {
    await listen(app, port, host);
  } catch (e) {
    const taken = (e as NodeJS.ErrnoException).code === "EADDRINUSE";
    if (!taken && !(e instanceof ClaimError)) throw e;
    // the port is another program's; or another process claimed the home, or kept taking it, while this one started
    console.error(
      `luxebots: ${taken ? `port ${port} is taken by another program: close it, or choose another port with --port` : errorText(e)}`,
    );
    return 1;
  }
  // the first look at what is new, so the page that opens knows
  parts.luxebots?.();
  void parts.auth.cli.view();
  if (open) openBrowser(`http://${formatHost(browserHost)}:${port}`);
  return 0;
}

async function run(argv: string[]): Promise<number> {
  const { values, positionals } = parse(argv);
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (values.version) {
    console.log(`luxebots ${VERSION}`);
    return 0;
  }
  const [cmd, ...rest] = positionals;
  if (cmd !== undefined && !["serve", "user", "secret", "chat"].includes(cmd)) {
    throw new UsageError(
      `argument cmd: invalid choice: '${cmd}' (choose from 'serve', 'user', 'secret', 'chat')`,
    );
  }
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!Number.isInteger(port)) {
    throw new UsageError(`argument --port: invalid int value: '${values.port}'`);
  }
  const rawHost = values.host;
  if (rawHost !== undefined && rawHost.trim() === "") {
    throw new UsageError("argument --host: cannot be empty");
  }
  const host = rawHost?.trim() ?? DEFAULT_HOST;
  const remoteOrigins: string[] = [];
  for (const raw of values.remote ?? []) {
    const valid = validRemoteOrigin(raw);
    if (valid === null) {
      throw new UsageError(
        `argument --remote: invalid origin '${raw}' (use https://..., http://localhost[:port], http://127.0.0.1[:port], http://[::1][:port], or *)`,
      );
    }
    remoteOrigins.push(valid);
  }

  // before anything reads a credential, whatever an older luxebots kept elsewhere moves into the store
  const secrets = cmd === "user" ? null : await moved();
  if (cmd === "chat") return chatCommand(values, port);
  const users = new Users(path.join(home(), "users.json"));
  if (cmd === "user") {
    console.log(runUser(users, rest[0], rest[1], values.admin));
    return 0;
  }
  if (cmd === "secret" && secrets) {
    const closed = sealHome();
    if (closed) console.error(`luxebots: ${closed}`);
    return runSecret(rest[0], rest[1], values["no-check"], {
      secrets,
      input: process.stdin,
      out: process.stdout,
      err: process.stderr,
    });
  }
  const store = secrets ?? Secrets.in(home());
  if (cmd !== "serve")
    return serve(
      () => ({ ...personalParts(store), app: values.app, remoteOrigins }),
      port,
      values.open,
      host,
    );
  if (users.all().length === 0)
    throw new UsageError("no users yet: luxebots user add <name> --admin");
  return serve(() => serverParts(users, store), port, values.open, host);
}

/** The command line: runs `argv` (without `node` and the script), answers the exit code. */
export async function main(argv: string[]): Promise<number> {
  try {
    return await run(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`${USAGE}\nluxebots: error: ${e.message}`);
    return 2;
  }
}

/**
 * Stop listening and drop every connection, then wait for `stop` (the app's background work,
 * which can be a model run of minutes) for `ms` at most: Ctrl+C must end the process.
 */
export async function shutdown(
  server: Server,
  stop: () => Promise<void>,
  ms = 5000,
): Promise<void> {
  server.close();
  server.closeAllConnections();
  await timeout(stop(), ms).catch(() => undefined);
}

const OPTIONS = {
  port: { type: "string" },
  host: { type: "string" },
  remote: { type: "string", multiple: true },
  admin: { type: "boolean", default: false },
  continue: { type: "boolean", default: false },
  model: { type: "string" },
  effort: { type: "string" },
  print: { type: "string", short: "p" },
  "no-check": { type: "boolean", default: false },
  open: { type: "boolean", default: false },
  app: { type: "boolean", default: false }, // the desktop app's own: its window is the interface, a browser a chat channel
  version: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
} as const;

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
