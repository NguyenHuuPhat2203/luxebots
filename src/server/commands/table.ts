import type { CommandRow } from "../../core/wire.ts";
import { isProvider } from "../../integrations/git_contract.ts";
import { TOKEN_PREFIXES } from "../../std/redact.ts";
import type { AppCommand, Via } from "./part.ts";

export const APP_ARGS: string =
  "[token <bot token> | allow <user id> | deny <user id> | ignore <user id> | owner <user id>|none | disconnect | on | off | reports on|off]";

function appRow(name: string, about: string): CommandRow {
  return [`/${name}`, APP_ARGS, about];
}

export function appRows(chats: ReadonlyMap<string, AppCommand>): CommandRow[] {
  return [...chats]
    .filter(([name]) => !COMMANDS.some(([row]) => row === `/${name}`))
    .map(([name, app]) => appRow(name, `chat from ${app.label}`));
}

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
      " approval yolo|exec|always-ask | watchdog on [model]|off | challenge on|off |" +
      " cost <usd>|default | daily <usd>|off | parallel <n>|default |" +
      " remote on <origin...>|off]",
    "per-role model and effort (roles, the developer's review and test subagents; <model> an" +
      " alias, anthropic/<name>, or openai[/<name>] or google[/<name>] for a role that only reads);" +
      " cache: how long conversations stay cached; watchdog: a cheap reviewer that steers the" +
      " developer's turn as it runs; challenge: a written report is challenged; cost: what a feature may cost before it halts; daily: what" +
      " all agents together may cost in a day; parallel: how many agents work at once;" +
      " remote: opt-in mobile web access for allowed browser origins",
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
    '<goal> --metric "<command>" [--lower|--higher] [--max N] [--budget <usd>] [--baseline N] | status | stop | discard',
    "the developer tries one change at a time in a git worktree; a change that improves the command's METRIC line by more than the baseline's own spread is committed on autoresearch/<id>, the rest is put back",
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

export const HELP: string = `commands: ${COMMANDS.map(([name, args, about]) => `${name}${args && ` ${args}`} (${about})`).join(", ")}`;

export const ADMIN_COMMANDS: readonly string[] = [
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

export const TYPE_IN_WEB_UI: string = "type it in the web UI";

interface SaidLine {
  readonly said: string;
  readonly word: string | undefined;
  readonly second: string | undefined;
}

interface SecretRule {
  matches(line: SaidLine): boolean;
  readonly why: string;
}

function holds(said: string, whose: keyof typeof TOKEN_PREFIXES): boolean {
  return TOKEN_PREFIXES[whose].some((prefix) => said.includes(prefix));
}

function isAppTokenLine({ word, second }: SaidLine): boolean {
  if (!word?.startsWith("/") || second !== "token") return false;
  const row = COMMANDS.find(([name]) => name === word);
  return row === undefined || row[1] === APP_ARGS;
}

const SECRET_RULES: readonly SecretRule[] = [
  {
    matches: ({ word }: SaidLine): boolean => word === "/secret",
    why: "keys and tokens go in the web UI (Settings › Connections) or `luxebots secret set`",
  },
  {
    matches: ({ said, word }: SaidLine): boolean => holds(said, "anthropic") || word === "/login",
    why: "/login and keys go in the web UI",
  },
  { matches: isAppTokenLine, why: "bot tokens go in the web UI (Connections)" },
  {
    matches: ({ said }: SaidLine): boolean => said.includes("hooks.slack.com/"),
    why: "Slack webhook URLs go in the web UI (Settings)",
  },
  {
    matches: ({ said }: SaidLine): boolean => holds(said, "slack"),
    why: "Slack tokens go in the web UI (Settings)",
  },
  {
    matches: ({ said, word, second }: SaidLine): boolean =>
      holds(said, "googleSecret") || (word === "/inbox" && second === "gmail"),
    why: "Gmail client secrets go in the web UI (Settings › Connections)",
  },
  {
    matches: ({ said }: SaidLine): boolean => holds(said, "googleKey"),
    why: "Google API keys go in the web UI (Settings)",
  },
  {
    matches: ({ said, word, second }: SaidLine): boolean =>
      holds(said, "git") || (word === "/git" && isProvider(second)),
    why: "git tokens go in the web UI (Settings › Connections)",
  },
  {
    matches: ({ said }: SaidLine): boolean => holds(said, "aws"),
    why: "AWS keys go in the web UI (Settings)",
  },
];

export function secretRefusal(said: string, via: Via): string | null {
  if (via === "web") return null;
  const [word, second] = said.split(/\s+/).filter(Boolean);
  const line: SaidLine = { said, word, second };
  return SECRET_RULES.find((rule) => rule.matches(line))?.why ?? null;
}

export function appBarred(cmd: string, apps: Iterable<string>): boolean {
  return cmd === "/logout" || cmd === "/mobile" || [...apps].some((name) => cmd === `/${name}`);
}
