/**
 * The one table behind `/help` and the palette (`GET /api/commands`), and the one home of the
 * rules about where a command may be typed: the admin's, and the secrets that never go
 * through a chat.
 */
import { TOKEN_PREFIXES } from "../../core/flow.ts";
import type { CommandRow } from "../../core/wire.ts";
import { isProvider } from "../../integrations/git_host.ts";
import type { AppCommand, Via } from "./part.ts";

/** What every chat app's `/<name>` takes (`ChatBridge.command`). */
export const APP_ARGS =
  "[token <bot token> | allow <user id> | deny <user id> | ignore <user id> | owner <user id>|none | disconnect | on | off | reports on|off]";

/** The palette row of a chat app's `/<name>`. */
const appRow = (name: string, about: string): CommandRow => [`/${name}`, APP_ARGS, about];

/** The rows of the chat apps that `COMMANDS` does not name: what `GET /api/commands` adds. */
export function appRows(chats: ReadonlyMap<string, AppCommand>): CommandRow[] {
  return [...chats]
    .filter(([name]) => !COMMANDS.some(([row]) => row === `/${name}`))
    .map(([name, app]) => appRow(name, `chat from ${app.label}`));
}

/**
 * Every command the chat box takes, in the order the palette lists them: the one place
 * `/help`'s text is built from and `GET /api/commands` serves to the web UI.
 */
export const COMMANDS: readonly CommandRow[] = [
  [
    "/login",
    "anthropic|openai|google subscription | api-key <key>",
    "sign a provider in: its subscription or its API key (only one at a time per provider)",
  ],
  ["/status", "", "which Claude Code runs, how each provider is signed in"],
  [
    "/update",
    "",
    "update the Claude Code installed on this machine with its own update command; luxebots never does it by itself",
  ],
  ["/logout", "anthropic|openai|google", "sign a provider out of the sign-in in use"],
  [
    "/settings",
    "[<role> <model> [effort] | <role> default | cache 1h|5m|default | flows on|off |" +
      " approval yolo|exec|always-ask | watchdog on [model]|off |" +
      " cost <usd>|default | daily <usd>|off | parallel <n>|default]",
    "per-role model and effort (roles, the developer's review and test subagents; <model> an" +
      " alias, anthropic/<name>, or openai[/<name>] or google[/<name>] for a role that only reads);" +
      " cache: how long conversations stay cached; watchdog: a cheap reviewer that steers the" +
      " developer's turn as it runs; cost: what a feature may cost before it halts; daily: what" +
      " all agents together may cost in a day; parallel: how many agents work at once",
  ],
  [
    "/secret",
    "[set <name> <value> | drop <name>]",
    "the keys and tokens luxebots keeps in one file (names only; the web UI's Keys & tokens card)",
  ],
  ["/agents", "[copy <role>]", "custom personas; copy a built-in template to edit"],
  [
    "/trust",
    "[on | off]",
    "whether this folder's own files count: its CLAUDE.md and .claude/, its checks, and commands that run unasked",
  ],
  ["/clear", "", "lobby: forget history and context, keep cost"],
  ["/new", "", "lobby: fresh session"],
  ["/compact", "", "lobby: shrink the context"],
  [
    "/fork",
    "[<n>]",
    "web and terminal chats: a new chat from your n-th message back (the last, by default), the conversation as it was before it; files stay as they are",
  ],
  [
    "/btw",
    "<question>",
    "a side question about this chat, read-only, on a copy of its developer's session: the developer never sees it",
  ],
  ["/steer", "<text>", "tell the running turn something now, or start a turn with it"],
  ["/repo", "[<n>]", "chat apps: the projects you can work in; <n> switches to that one"],
  ["/stop", "", "chat apps: stop the turn running in this chat (the web UI has its Stop button)"],
  [
    "/subagent",
    "[stop <id> | steer <id> <text> | revive <id> <text>]",
    "the chat's subagents with their ids; stop one, tell a running one something, or revive one that ended",
  ],
  [
    "/retry",
    "[<feature> [<what to do differently>]]",
    "start again what failed in a halted feature, or a push or MR/PR that failed; finished work is kept, and the agents that start are told what you say",
  ],
  [
    "/fix",
    "<feature> [<what to fix>]",
    "a fix round on a feature whose MR/PR is open: for what you say, its failed CI, its conflicts",
  ],
  [
    "/urgent",
    "<feature> [off]",
    "its agents go ahead of the other features' when there is a line for a place to work",
  ],
  [
    "/cancel",
    "<feature> [<why>]",
    "end a feature: its agents stop, what no one approved yet is put back",
  ],
  ["/delete", "<feature>", "wipe a feature and restart it, cost 0"],
  [
    "/approve",
    "[<id>]",
    "let the chat's waiting tool call run, else keep its change, else approve a feature at a gate",
  ],
  [
    "/reject",
    "[<id>] <why>",
    "deny the chat's waiting tool call, else send its change back, else a feature at a gate: say what to change",
  ],
  [
    "/inbox",
    "[mock | outlook <client-id> <tenant-id> | gmail <client-id> <client-secret> | login [outlook|gmail]" +
      " | remove <outlook|gmail|mock> | on | off | skip [<sender>] | unskip <sender>" +
      " | keep <days> | slack <webhook url>|off]",
    "Outlook and Gmail inbox, summed up, a digest at 09:00 (in Slack too); ask the rest in the Inbox chat",
  ],
  [
    "/git",
    "[gitlab|github <token> [url] | disconnect <provider> | on | off | interval <seconds> | poll | bot on|off]",
    "GitLab/GitHub MR/PR shipping and merge polling",
  ],
  [
    "/mcp",
    "[add <name> <command> [args...] | add <name> --url <url> [--sse] | on|off <name> | roles <name> <role,...|all> | reads <name> on|off | drop <name>]",
    "your own MCP servers for the agents: Claude's roles that write get them, their tools wait for your OK as /settings approval says; headers and environment go in the web UI (Keys & tokens)",
  ],
  [
    "/routine",
    "[add <when> [model] <what> | cleanup <when> [model] | report <when> [model] [how to write it]" +
      " | news <when> [model] <topic> | memory <when> [model] | slack <id> <webhook url>|off" +
      " | pause <id> | resume <id> | run <id> | rm <id>]",
    "scheduled read-only runs; <when>: daily HH:MM | weekly mon..sun HH:MM | every <N>m|h",
  ],
  [
    "/retro",
    "[apply <n>]",
    "what keeps going wrong across the developer's changes and features, with a rule or check for each",
  ],
  [
    "/stats",
    "",
    "how the changes and features went in numbers: signed first time, fix rounds, cost, by week",
  ],
  [
    "/autoresearch",
    '<goal> --metric "<command>" [--lower|--higher] [--max N] [--budget <usd>] | status | stop | discard',
    "the developer tries one change at a time in a git worktree; a change that improves the command's METRIC line is committed on autoresearch/<id>, the rest is put back",
  ],
  ["/flow", "[<name> <request>]", "the repo's flows (steps and gates); start a feature on one"],
  ["/learn", "[<what>]", "the developer turns what this chat taught it into a repo skill"],
  [
    "/export",
    "[md|html] [--raw]",
    "this chat as a Markdown or HTML file, secrets and personal data taken out; --raw (the admin's) keeps them",
  ],
  ["/search", "<text>", "every chat and feature of this project"],
  [
    "/memory",
    "[<file|feature|topic|#id> | forget <id> [why] | keep <id> | rm <id|file.md> | apply <n> | export]",
    "facts the team recorded (with sources) and the auto memory's files; export for Obsidian",
  ],
  [
    "/mobile",
    "[url <https://...> | pair [origin] | revoke <id> | rename <id> <name>]",
    "paired mobile devices, this computer's public HTTPS URL, and 5-minute QR pairing",
  ],
  appRow("telegram", "chat from Telegram: a bot you make with @BotFather"),
  appRow("discord", "chat from Discord DMs: a bot you make in the Discord developer portal"),
  appRow(
    "slack",
    "chat from Slack DMs and channels: an app you make from docs/slack-app-manifest.json",
  ),
];

export const HELP = `commands: ${COMMANDS.map(([name, args, about]) => `${name}${args && ` ${args}`} (${about})`).join(", ")}`;

/**
 * On a company server these change what everyone uses (the credential, models, personas)
 * or show it (/status: the account behind the key, the server's folders), or run a command
 * the repo declares (/autoresearch); /subagent acts on a running agent, which is the owner's call.
 */
export const ADMIN: readonly string[] = [
  "/login",
  "/logout",
  "/status",
  "/update",
  "/settings",
  "/agents",
  "/secret",
  "/mobile",
  "/slack",
  "/subagent",
  "/autoresearch",
];

/** Slash commands allowed when typed from a paired mobile device (`via: "mobile"`). */
export const MOBILE_COMMANDS: readonly string[] = [
  "/help",
  "/new",
  "/clear",
  "/compact",
  "/steer",
  "/btw",
  "/flow",
  "/approve",
  "/reject",
  "/retry",
  "/fix",
  "/cancel",
  "/delete",
  "/urgent",
  "/subagent",
  "/search",
  "/learn",
  "/retro",
  "/stats",
];

/** What `Commands` tells a chat app's chat that types `/logout` or an app's own command: where to type it. */
export const ROUTE = "type it in the web UI";

/**
 * Why `said` may not come in `via`, or null: the secrets that never go through a chat, the
 * editor's included: a key, a bot's token (Slack's too), a Slack webhook URL or a
 * Gmail client secret. Every way in
 * asks this, and ends its own refusal with where it was (the editor adds why a title may
 * already have leaked it). The web UI is the owner's: nothing is refused there.
 */
export function secretRefusal(said: string, via: Via): string | null {
  if (via === "web") return null;
  const [word, sub] = said.split(/\s+/).filter(Boolean);
  if (word === "/secret")
    return "keys and tokens go in the web UI (Settings › Connections) or `luxebots secret set`";
  const holds = (whose: keyof typeof TOKEN_PREFIXES) =>
    TOKEN_PREFIXES[whose].some((t) => said.includes(t));
  if (holds("anthropic") || word === "/login") {
    return "/login and keys go in the web UI";
  }
  // `/<app> token <t>`: any word but a command of `COMMANDS` that is not a chat app's (`/search
  // token` is a search). Unknown words count as apps, so one added later is covered without
  // the map, which the editor and the bridges do not hold.
  const row = COMMANDS.find(([name]) => name === word);
  if (word?.startsWith("/") && sub === "token" && (row === undefined || row[1] === APP_ARGS)) {
    return "bot tokens go in the web UI (Connections)";
  }
  if (said.includes("hooks.slack.com/")) {
    return "Slack webhook URLs go in the web UI (Settings)";
  }
  if (holds("slack")) return "Slack tokens go in the web UI (Settings)";
  if (holds("googleSecret") || (word === "/inbox" && sub === "gmail")) {
    return "Gmail client secrets go in the web UI (Settings › Connections)";
  }
  if (holds("googleKey")) {
    return "Google API keys go in the web UI (Settings)";
  }
  if (holds("git") || (word === "/git" && isProvider(sub))) {
    return "git tokens go in the web UI (Settings › Connections)";
  }
  if (holds("aws")) return "AWS keys go in the web UI (Settings)";
  return null;
}

/**
 * Whether `cmd`, the first word of a line typed in a chat app's chat, may not run from there:
 * `/logout` and the apps' own commands would sign the harness out or put a token on the app's
 * servers. `apps` = the names of the chat apps here. The web UI types into an app's chat too,
 * and is the owner's: `Commands` asks this only of a line that came through a bridge.
 */
export function appBarred(cmd: string, apps: Iterable<string>): boolean {
  return cmd === "/logout" || cmd === "/mobile" || [...apps].some((name) => cmd === `/${name}`);
}
