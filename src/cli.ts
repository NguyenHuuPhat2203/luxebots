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
 * `luxebots import [<hrstcrew home>] [--force]` copies what a hrstcrew install kept
 * (features, chats, memory, settings, agents, the inbox) into this home; the Claude login
 * is not copied: /login again in the web UI.
 */
import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { parseArgs } from "node:util";
import { timeout } from "./aio.ts";
import { ClaudeAuth } from "./auth.ts";
import { ClaudeBrain } from "./claude.ts";
import { CodexBrain, WithCodex } from "./codex.ts";
import { ValueError } from "./compat.ts";
import { home } from "./home.ts";
import { importHome } from "./importer.ts";
import { Inbox } from "./inbox.ts";
import { DiscordChat } from "./ui/discord_chat.ts";
import { buildProject } from "./ui/project.ts";
import { type App, createApp, type MakeChats } from "./ui/server.ts";
import { TelegramChat } from "./ui/telegram_chat.ts";
import { Users } from "./users.ts";

const HRSTCREW_HOME = "D:/Work/hrst-ai-multi-agent-coding/.hrstcrew";
const USAGE =
  "usage: luxebots [-h] [--port PORT] {serve,user,import} ...\n" +
  "       luxebots serve [--port PORT]\n" +
  "       luxebots user {add,remove,list} [name] [--admin]\n" +
  "       luxebots import [hrstcrew-home] [--force]";

/** argparse's `ap.error`: usage and the message to stderr, exit 2. */
function fail(message: string): never {
  console.error(`${USAGE}\nluxebots: error: ${message}`);
  process.exit(2);
}

async function main(): Promise<void> {
  let args: ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>;
  try {
    args = parseArgs({ options: OPTIONS, allowPositionals: true });
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  const { values, positionals } = args;
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const [cmd, ...rest] = positionals;
  if (cmd !== undefined && !["serve", "user", "import"].includes(cmd)) {
    return fail(`argument cmd: invalid choice: '${cmd}' (choose from 'serve', 'user', 'import')`);
  }
  const port = values.port === undefined ? 8765 : Number(values.port);
  if (!Number.isInteger(port)) return fail(`argument --port: invalid int value: '${values.port}'`);

  if (cmd === "import") {
    try {
      const report = importHome(rest[0] ?? HRSTCREW_HOME, home(), { force: values.force });
      console.log(`copied ${report.copied.length}`);
      for (const f of report.copied) console.log(`  ${f}`);
      console.log(`skipped ${report.skipped.length}`);
      for (const f of report.skipped) console.log(`  ${f}`);
      for (const n of report.notes) console.log(`note: ${n}`);
    } catch (e) {
      console.error(`luxebots: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    }
    return;
  }

  const root = home();
  const users = new Users(path.join(root, "users.json"));
  if (cmd === "user") {
    const [action, name] = rest;
    if (!["add", "remove", "list"].includes(action ?? "")) {
      return fail(
        `argument action: invalid choice: '${action ?? ""}' (choose from 'add', 'remove', 'list')`,
      );
    }
    if (action === "list") {
      console.log(
        users
          .all()
          .map((u) => `${u.name}${u.admin ? " (admin)" : ""}`)
          .join("\n"),
      );
    } else if (!name) {
      return fail(`user ${action} needs a name`);
    } else if (action === "add") {
      let key: string;
      try {
        key = users.add(name, values.admin);
      } catch (e) {
        if (e instanceof ValueError) return fail(e.message);
        throw e;
      }
      console.log(`${name}: ${key}\nShown once. It goes in \`apiKey\` of their VS Code model.`);
    } else {
      console.log(users.remove(name) ? "removed" : `no user ${name}`);
    }
    return;
  }

  const auth = new ClaudeAuth(path.join(root, "claude"));
  const ledger = path.join(root, "session_costs.json");
  let app: App;
  if (cmd === "serve") {
    if (users.all().length === 0) return fail("no users yet: luxebots user add <name> --admin");
    // No Codex: it would run on this machine's disk.
    const brain = new WithCodex(new ClaudeBrain({ env: auth.env, disk: false, ledger }), null);
    app = createApp(null, auth, brain, root, users);
    console.log(`company server\nhome ${root}\nhttp://127.0.0.1:${port}`);
  } else {
    const repo = path.join(process.cwd(), "workspaces");
    mkdirSync(repo, { recursive: true });
    const brain = new WithCodex(new ClaudeBrain({ env: auth.env, ledger }), new CodexBrain());
    // a personal install's mailbox and chat apps (a third app is one more bridge in this list);
    // a company server would need a set per user
    const chats: MakeChats = (hub, note) => ({
      inbox: new Inbox(root, brain, note),
      apps: new Map(
        [new TelegramChat(root, hub), new DiscordChat(root, hub)].map((b) => [b.name, b]),
      ),
    });
    app = createApp(buildProject(repo, brain, root), auth, brain, root, null, chats);
    console.log(`repo ${repo}\nhome ${root}\nhttp://127.0.0.1:${port}`);
  }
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

if (import.meta.main) await main();
