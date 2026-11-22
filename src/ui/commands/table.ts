/**
 * The one table behind `/help` and the palette (`GET /api/commands`), and the one home of the
 * rules about where a command may be typed: the admin's, and the secrets that never go
 * through a chat.
 */
import type { CommandRow } from "../../wire.ts";
import type { AppCommand, Via } from "./part.ts";

/** What every chat app's `/<name>` takes (`ChatBridge.command`). */
export const APP_ARGS =
  "[token <bot token> | allow <user id> | deny <user id> | ignore <user id> | disconnect | on | off | reports on|off]";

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
    "subscription | api <key>",
    "sign in: subscription or Anthropic API key (only one at a time)",
  ],
  ["/code", "<code>", "finish a subscription sign-in with the code from its link"],
  ["/status", "", "who is logged in, quota"],
  ["/logout", "", "sign out of whichever is in use"],
  [
    "/settings",
    "[<role> <model> [effort] | <role> default | cache 1h|5m|default]",
    "per-role model and effort (roles, the developer's review and test subagents; <model> codex" +
      " or codex:<name> puts a role that only reads on Codex); cache: how long conversations" +
      " stay cached",
  ],
  ["/agents", "[copy <role>]", "custom personas; copy a built-in template to edit"],
  ["/clear", "", "lobby: forget history and context, keep cost"],
  ["/new", "", "lobby: fresh session"],
  ["/compact", "", "lobby: shrink the context"],
  ["/delete", "<feature>", "wipe a feature and restart it, cost 0"],
  ["/approve", "[<feature>]", "approve a feature waiting at a gate"],
  ["/reject", "<feature> <what to change>", "send a waiting feature back with what to change"],
  [
    "/inbox",
    "[mock | setup <client-id> <tenant-id> | login | on | off | skip [<sender>] | unskip <sender>" +
      " | keep <days> | slack <webhook url>|off]",
    "Outlook inbox, summed up, a digest at 09:00 (in Slack too); ask the rest in the Inbox chat",
  ],
  [
    "/routine",
    "[add <when> [model] <what> | cleanup <when> | report <when> [how to write it] | news <when>" +
      " <topic> | memory <when> [model] | slack <id> <webhook url>|off | pause <id> | resume <id>" +
      " | run <id> | rm <id>]",
    "scheduled read-only runs; <when>: daily HH:MM | weekly mon..sun HH:MM | every <N>m|h",
  ],
  [
    "/steer",
    "[apply <n>]",
    "what keeps going wrong across features, with a rule or check for each",
  ],
  [
    "/stats",
    "",
    "how the features went in numbers: gates signed first time, fix rounds, cost, by week",
  ],
  ["/flow", "[<name> <request>]", "the repo's flows (steps and gates); start a feature on one"],
  ["/learn", "[<what>]", "the developer turns what this chat taught it into a repo skill"],
  ["/search", "<text>", "every chat and feature of this project"],
  [
    "/memory",
    "[<file|feature|topic|#id> | forget <id> [why] | keep <id> | rm <id|file.md> | apply <n> | export]",
    "facts the team recorded (with sources) and the auto memory's files; export for Obsidian",
  ],
  appRow("telegram", "chat from Telegram: a bot you make with @BotFather"),
  appRow("discord", "chat from Discord DMs: a bot you make in the Discord developer portal"),
];

export const HELP = `commands: ${COMMANDS.map(([name, args, about]) => `${name}${args && ` ${args}`} (${about})`).join(", ")}`;

/**
 * On a company server these change what everyone uses (the credential, models, personas)
 * or show it (/status: the account behind the key, the server's folders).
 */
export const ADMIN: readonly string[] = [
  "/login",
  "/code",
  "/logout",
  "/status",
  "/settings",
  "/agents",
];

/** Why `/logout` and a chat app's own commands are not typed in a chat app: the one reason that is no secret. */
export const ROUTE = "type it in the web UI";

/**
 * Why `said` may not come in `via`, or null: every "not through this way in" rule.
 * - Never through a chat, the editor's included: a key, an OAuth code, a bot's token or a
 *   Slack webhook URL. Every way in asks this, and ends its own refusal with where it was
 *   (the editor adds why a title may already have leaked it).
 * - Never through a chat app's bridge: `/logout` and the apps' own commands, which would sign
 *   the harness out or put a token on the app's servers (the web UI types into an app's
 *   chat too, and is the owner's). Asked only when `apps`, the names of the chat apps here,
 *   is given: `Commands` has them; a bridge asks about secrets before the text is a command.
 * - The web UI is the owner's: nothing is refused.
 */
export function refusal(said: string, via: Via, apps?: Iterable<string>): string | null {
  if (via === "web") return null;
  const [word, sub] = said.split(/\s+/).filter(Boolean);
  if (said.includes("sk-ant-") || ["/login", "/code"].includes(word)) {
    return "/login, /code and keys go in the web UI";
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
  if (via === "app" && apps !== undefined) {
    const cmd = said.trim().split(" ", 1)[0];
    if (cmd === "/logout" || [...apps].some((name) => cmd === `/${name}`)) return ROUTE;
  }
  return null;
}
