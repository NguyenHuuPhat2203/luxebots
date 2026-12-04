/**
 * Run: luxebots [--port 8765]   (or: node src/cli.ts)
 *
 * The default project is `workspaces/` under the folder luxebots starts in (made if missing);
 * an editor talking to /v1/chat/completions gets a project for the workspace it names instead.
 * Harness state never lives there: see `home` (<install>/.luxebots, override LUXEBOTS_HOME).
 * Log in once from the chat box with /login.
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
import { ClaudeAuth } from "./brains/auth.ts";
import { type Brain, ByModel } from "./brains/brain.ts";
import { ClaudeBrain } from "./brains/claude.ts";
import { CodexBrain, codexRoute } from "./brains/codex.ts";
import { GeminiBrain, type GeminiKey, geminiRoute } from "./brains/gemini.ts";
import { asEffort, EFFORTS } from "./core/domain.ts";
import { GitConfig } from "./core/git_config.ts";
import { home, sealHome } from "./core/home.ts";
import { Users } from "./core/users.ts";
import { INBOX_CHAT, Inbox } from "./mail/inbox.ts";
import { timeout } from "./std/aio.ts";
import { errorText, resolveReal, ValueError } from "./std/compat.ts";
import type { ChatBridge, Hub } from "./ui/chat_apps/chat_bridge.ts";
import { DiscordChat } from "./ui/chat_apps/discord_chat.ts";
import { SlackChat } from "./ui/chat_apps/slack_chat.ts";
import { TelegramChat } from "./ui/chat_apps/telegram_chat.ts";
import { EditorEndpoint } from "./ui/editor/chat.ts";
import { EDITOR_TOOLS, type EditorTools, NO_TOOLS } from "./ui/editor/tools.ts";
import type { Shared } from "./ui/project.ts";
import { Projects } from "./ui/projects.ts";
import { type App, createApp } from "./ui/server.ts";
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
  "usage: luxebots [-h] [--port PORT] {serve,user,chat} ...\n" +
  "       luxebots serve [--port PORT]\n" +
  "       luxebots user {add,remove,list} [name] [--admin]\n" +
  "       luxebots chat [--port PORT] [--continue] [--model MODEL] [--effort EFFORT] [-p TEXT]";

/** Wrong arguments: `main` prints the usage and the message, and exits 2 (argparse's `ap.error`). */
class UsageError extends Error {}

/** A personal install: its default repo, and the mailbox and chat apps if it has them. */
export interface Personal {
  readonly repo: string;
  /** makes the mailbox, which posts its notes to `note`; null: none */
  readonly inbox: ((note: (text: string) => void) => Inbox) | null;
  /** makes the chat apps, which talk back to the app through `hub`; null: none */
  readonly bots: ((hub: Hub) => ChatBridge<string | number>[]) | null;
  /** the owner's git hosts (`<home>/git.json`); null: a terminal chat's own app has none */
  readonly git: GitConfig | null;
  /** the Gemini API key of this home (`/gemini`); absent: none */
  readonly gemini?: GeminiKey | null;
}

/** What a process is made of: its identity, its brain, and a personal install's or a company server's own. */
interface Parts {
  readonly auth: ClaudeAuth;
  readonly brain: Brain;
  /** company server: who may use it (null: a personal install) */
  readonly users: Users | null;
  /** personal install (null: a company server, which never has a mailbox or a bot per user) */
  readonly personal: Personal | null;
  /** What an editor lends the agents (`LUXEBOTS_EDITOR_TOOLS`); default mcp */
  readonly editorTools?: EditorTools;
}

/**
 * Builds everything the whole process shares and wires it: the registry of projects, the
 * mailbox and the chat apps, the editor endpoint, the hub the bots talk back through.
 * Two cycles stay as closures: the mailbox and the hub reach the projects, and the
 * projects reach the editor endpoint, only once they are called.
 */
export function compose(
  parts: Parts,
  period?: number,
  light = false,
): { app: App; projects: Projects } {
  const { auth, brain, users, personal, editorTools } = parts;
  const nothing = users ? NO_TOOLS : null; // what agents get when no editor lends tools
  let projects: Projects;
  const hub: Hub = {
    current: () => projects.current(""),
    projects: () => projects.all(),
    // only the bridges call this: text typed in an app, not the web composer's
    command: (p, text, chat) =>
      p.commands.run(text, { chat, kit: nothing, admin: true, via: "app" }),
    known: () => projects.known(""),
    switch: (ws) => projects.use(projects.for("", ws)),
    loggedIn: () => auth.loggedIn(),
    changed: () => projects.current("").channels.push({ type: "connections", channel: "" }),
  };
  const inbox =
    personal?.inbox?.((text) => projects.current("").channels.alert(INBOX_CHAT, text)) ?? null;
  const git = personal?.git ?? null;
  const apps = new Map((personal?.bots?.(hub) ?? []).map((b) => [b.name, b] as const));
  const shared: Shared = {
    auth,
    inbox,
    git,
    gemini: personal?.gemini ?? null,
    apps,
    nothing,
    editorKit: (chat) => editor.kit(chat),
  };
  projects = new Projects(brain, shared, personal?.repo ?? null);
  const editor = new EditorEndpoint(
    { projects, loggedIn: () => auth.loggedIn(), nothing },
    { tools: editorTools ?? "mcp" },
  );
  if (personal) projects.for("", ""); // the default project exists from the start
  const app = createApp(
    { projects, auth, inbox, git, gemini: shared.gemini, apps, nothing },
    editor,
    users,
    period,
    light,
  );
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

/** The real identity, brain, mailbox and bots of `luxebots` (`serve`: a company server). */
function realParts(serve: boolean, users: Users, chatRepo?: string): Parts {
  const editorTools = editorToolsOf(process.env.LUXEBOTS_EDITOR_TOOLS); // read once, for every request; compose defaults it
  const root = home();
  const auth = new ClaudeAuth(path.join(root, "claude"));
  const ledger = path.join(root, "session_costs.json");
  if (serve) {
    // No Codex and no Gemini: they would read this machine's disk.
    const claude = new ClaudeBrain({ env: auth.env, disk: false, ledger });
    const brain = new ByModel(claude, [codexRoute(null), geminiRoute(null)]);
    return { auth, brain, users, personal: null, editorTools };
  }
  const gemini = new GeminiBrain(root);
  const brain = new ByModel(new ClaudeBrain({ env: auth.env, ledger }), [
    codexRoute(new CodexBrain()),
    geminiRoute(gemini),
  ]);
  if (chatRepo !== undefined) {
    // a terminal chat's app: the folder it runs in, and no mailbox or chat app
    return {
      auth,
      brain,
      users: null,
      personal: { repo: chatRepo, inbox: null, bots: null, git: null, gemini: gemini.key },
      editorTools,
    };
  }
  const repo = path.join(process.cwd(), "workspaces");
  mkdirSync(repo, { recursive: true });
  // another app is one more bridge in this list
  const bots = (hub: Hub) => [
    new TelegramChat(root, hub),
    new DiscordChat(root, hub),
    new SlackChat(root, hub),
  ];
  const personal = {
    repo,
    inbox: (note: (text: string) => void) => new Inbox(root, brain, note),
    bots,
    git: new GitConfig(path.join(root, "git.json")),
    gemini: gemini.key,
  };
  return { auth, brain, users: null, personal, editorTools };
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

/** The port the server listens on unless told otherwise. */
const DEFAULT_PORT = 8765;

/**
 * Listen on `port` (it rejects when the port is taken), claim the home (`HomeTaken` when a
 * live record names another process), and only then start the app's lifespan: a process that
 * loses the claim has picked up no work. Once it listens, the home's record says this process
 * holds the app, until the server closes. A request that comes before `start` is answered: its
 * project is built when asked for, and `start` leaves a built one as it is.
 */
async function bind(app: App, port: number, kind: ServerRecord["kind"]): Promise<Server> {
  const server = createServer(app.handler);
  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  server.listen(port, "127.0.0.1", listening.resolve);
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
async function listen(app: App, port: number): Promise<Server> {
  const server = await bind(app, port, "server");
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
  const users = new Users(path.join(home(), "users.json"));
  return compose(realParts(false, users, cwd), undefined, true);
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

async function run(argv: string[]): Promise<number> {
  const { values, positionals } = parse(argv);
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const [cmd, ...rest] = positionals;
  if (cmd !== undefined && !["serve", "user", "chat"].includes(cmd)) {
    throw new UsageError(
      `argument cmd: invalid choice: '${cmd}' (choose from 'serve', 'user', 'chat')`,
    );
  }
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!Number.isInteger(port)) {
    throw new UsageError(`argument --port: invalid int value: '${values.port}'`);
  }

  if (cmd === "chat") {
    const effort = values.effort;
    if (effort !== undefined && asEffort(effort) === null) {
      const choices = EFFORTS.map((e) => `'${e}'`).join(", ");
      throw new UsageError(
        `argument --effort: invalid choice: '${effort}' (choose from ${choices})`,
      );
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
  const root = home();
  const users = new Users(path.join(root, "users.json"));
  if (cmd === "user") {
    console.log(runUser(users, rest[0], rest[1], values.admin));
    return 0;
  }
  if (cmd === "serve" && users.all().length === 0) {
    throw new UsageError("no users yet: luxebots user add <name> --admin");
  }
  const live = await liveRecord();
  if (live) {
    console.error(`luxebots: this home is already served by ${holder(live)}`);
    return 1;
  }
  const sealed = sealHome();
  if (sealed) console.error(`luxebots: ${sealed}`);
  const parts = realParts(cmd === "serve", users);
  const { app } = compose(parts);
  console.log(
    parts.personal
      ? `repo ${resolveReal(parts.personal.repo)}\nhome ${root}\nhttp://127.0.0.1:${port}`
      : `company server\nhome ${root}\nhttp://127.0.0.1:${port}`,
  );
  try {
    await listen(app, port);
  } catch (e) {
    if (!(e instanceof ClaimError)) throw e;
    console.error(`luxebots: ${e.message}`); // another process claimed the home, or kept taking it, while this one started
    return 1;
  }
  return 0;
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
  admin: { type: "boolean", default: false },
  continue: { type: "boolean", default: false },
  model: { type: "string" },
  effort: { type: "string" },
  print: { type: "string", short: "p" },
  help: { type: "boolean", short: "h", default: false },
} as const;

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
