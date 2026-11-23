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
 *
 * `luxebots import <hrstcrew home> [--force]` copies what a hrstcrew install kept
 * (features, chats, memory, settings, agents, the inbox) into this home; the Claude login
 * is not copied: /login again in the web UI. Without the folder, HRSTCREW_HOME names it.
 */
import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { parseArgs } from "node:util";
import { timeout } from "./aio.ts";
import { ClaudeAuth } from "./auth.ts";
import type { Brain } from "./brain.ts";
import { ClaudeBrain } from "./claude.ts";
import { CodexBrain, WithCodex } from "./codex.ts";
import { errorText, resolveReal, ValueError } from "./compat.ts";
import { home } from "./home.ts";
import { importHome } from "./importer.ts";
import { INBOX_CHAT, Inbox } from "./inbox.ts";
import type { ChatBridge, Hub } from "./ui/chat_bridge.ts";
import { DiscordChat } from "./ui/discord_chat.ts";
import { EditorEndpoint } from "./ui/editor_chat.ts";
import { EDITOR_TOOLS, type EditorTools, NO_TOOLS } from "./ui/editor_tools.ts";
import type { Shared } from "./ui/project.ts";
import { Projects } from "./ui/projects.ts";
import { type App, createApp } from "./ui/server.ts";
import { SlackChat } from "./ui/slack_chat.ts";
import { TelegramChat } from "./ui/telegram_chat.ts";
import { Users } from "./users.ts";

const USAGE =
  "usage: luxebots [-h] [--port PORT] {serve,user,import} ...\n" +
  "       luxebots serve [--port PORT]\n" +
  "       luxebots user {add,remove,list} [name] [--admin]\n" +
  "       luxebots import [hrstcrew-home] [--force]";

/** Wrong arguments: `main` prints the usage and the message, and exits 2 (argparse's `ap.error`). */
class UsageError extends Error {}

/** A personal install: its default repo, and the mailbox and chat apps if it has them. */
export interface Personal {
  readonly repo: string;
  /** makes the mailbox, which posts its notes to `note`; null: none */
  readonly inbox: ((note: (text: string) => void) => Inbox) | null;
  /** makes the chat apps, which talk back to the app through `hub`; null: none */
  readonly bots: ((hub: Hub) => ChatBridge<string | number>[]) | null;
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
export function compose(parts: Parts, period?: number): { app: App; projects: Projects } {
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
    changed: () => projects.current("").channel.push({ type: "connections", feature_id: "" }),
  };
  const inbox =
    personal?.inbox?.((text) => projects.current("").channel.note(INBOX_CHAT, text)) ?? null;
  const apps = new Map((personal?.bots?.(hub) ?? []).map((b) => [b.name, b] as const));
  const shared: Shared = { auth, inbox, apps, nothing, editorKit: (chat) => editor.kit(chat) };
  projects = new Projects(brain, shared, personal?.repo ?? null);
  const editor = new EditorEndpoint(
    { projects, loggedIn: () => auth.loggedIn(), nothing },
    { tools: editorTools ?? "mcp" },
  );
  if (personal) projects.for("", ""); // the default project exists from the start
  const app = createApp({ projects, auth, inbox, apps, nothing }, editor, users, period);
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
function realParts(serve: boolean, users: Users): Parts {
  const editorTools = editorToolsOf(process.env.LUXEBOTS_EDITOR_TOOLS); // read once, for every request; compose defaults it
  const root = home();
  const auth = new ClaudeAuth(path.join(root, "claude"));
  const ledger = path.join(root, "session_costs.json");
  if (serve) {
    // No Codex: it would run on this machine's disk.
    const brain = new WithCodex(new ClaudeBrain({ env: auth.env, disk: false, ledger }), null);
    return { auth, brain, users, personal: null, editorTools };
  }
  const repo = path.join(process.cwd(), "workspaces");
  mkdirSync(repo, { recursive: true });
  const brain = new WithCodex(new ClaudeBrain({ env: auth.env, ledger }), new CodexBrain());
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
  };
  return { auth, brain, users: null, personal, editorTools };
}

/** `luxebots import`: copy `source` into this home and report; exit code 1 when that fails. */
export function runImport(source: string | undefined, force: boolean): number {
  if (source === undefined) {
    throw new UsageError("import needs the hrstcrew home: pass it, or set HRSTCREW_HOME");
  }
  try {
    const report = importHome(source, home(), { force });
    console.log(`copied ${report.copied.length}`);
    for (const f of report.copied) console.log(`  ${f}`);
    console.log(`skipped ${report.skipped.length}`);
    for (const f of report.skipped) console.log(`  ${f}`);
    for (const n of report.notes) console.log(`note: ${n}`);
    return 0;
  } catch (e) {
    console.error(`luxebots: ${errorText(e)}`);
    return 1;
  }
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

/** Start the app's lifespan and listen on `port`; SIGINT and SIGTERM stop both and end the process. */
async function listen(app: App, port: number): Promise<Server> {
  await app.start();
  const server = createServer(app.handler);
  server.listen(port, "127.0.0.1");
  let leaving = false;
  const leave = () => {
    if (leaving) return;
    leaving = true;
    // exit() runs the SDK's exit handler, which kills its child `claude` processes
    void shutdown(server, () => app.stop()).then(() => process.exit(0));
  };
  process.on("SIGINT", leave);
  process.on("SIGTERM", leave);
  return server;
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
  if (cmd !== undefined && !["serve", "user", "import"].includes(cmd)) {
    throw new UsageError(
      `argument cmd: invalid choice: '${cmd}' (choose from 'serve', 'user', 'import')`,
    );
  }
  const port = values.port === undefined ? 8765 : Number(values.port);
  if (!Number.isInteger(port)) {
    throw new UsageError(`argument --port: invalid int value: '${values.port}'`);
  }

  if (cmd === "import") return runImport(rest[0] ?? process.env.HRSTCREW_HOME, values.force);
  const root = home();
  const users = new Users(path.join(root, "users.json"));
  if (cmd === "user") {
    console.log(runUser(users, rest[0], rest[1], values.admin));
    return 0;
  }
  if (cmd === "serve" && users.all().length === 0) {
    throw new UsageError("no users yet: luxebots user add <name> --admin");
  }
  const parts = realParts(cmd === "serve", users);
  const { app } = compose(parts);
  console.log(
    parts.personal
      ? `repo ${resolveReal(parts.personal.repo)}\nhome ${root}\nhttp://127.0.0.1:${port}`
      : `company server\nhome ${root}\nhttp://127.0.0.1:${port}`,
  );
  await listen(app, port);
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
  force: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
} as const;

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
