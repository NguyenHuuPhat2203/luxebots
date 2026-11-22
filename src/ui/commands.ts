/**
 * Slash commands typed in the chat box: harness-level, never sent to an agent as typed.
 * Each command touches exactly one thing: auth, settings, the lobby's context window,
 * a feature's events, the inbox, the project's routines, its steering report, its scorecard,
 * its flows, its log (search), the agents' memory of it, the chat apps' bots.
 */

import { realpathSync, unlinkSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { CREW } from "../agents.ts";
import { isAbort } from "../aio.ts";
import type { ClaudeAuth } from "../auth.ts";
import * as checks from "../checks.ts";
import { isCodex } from "../codex.ts";
import { errorText, isFile, pyRepr } from "../compat.ts";
import type { Context } from "../context.ts";
import { ASK_ONLY, CODER_ROLES, describe, Role, type Toolkit } from "../domain.ts";
import { Flow } from "../flow.ts";
import { memoryFile, memoryFiles, projectDir } from "../home.ts";
import type { Inbox } from "../inbox.ts";
import { exportVault } from "../memory_export.ts";
import { type Orchestrator, waitingGate } from "../orchestrator/index.ts";
import type { Routines } from "../routines.ts";
import { ALIASES, EFFORTS, type Settings, TTLS } from "../settings.ts";
import * as stats from "../stats.ts";
import { USAGE as STEER_USAGE, type Steer } from "../steer.ts";
import { chatSource, SEARCH, type UiLog } from "../uilog.ts";

/** A slash command: its name, its arguments (as typed, "" for none) and what it does. */
export type CommandRow = readonly [name: string, args: string, about: string];

/** What every chat app's `/<name>` takes (`ChatBridge.command`). */
const APP_ARGS =
  "[token <bot token> | allow <user id> | deny <user id> | ignore <user id> | disconnect | on | off | reports on|off]";

/** The palette row of a chat app's `/<name>`. */
const appRow = (name: string, about: string): CommandRow => [`/${name}`, APP_ARGS, about];

/** The rows of the chat apps that `COMMANDS` does not name: what `GET /api/commands` adds. */
export function appRows(chats: ReadonlyMap<string, ChatCommand>): CommandRow[] {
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
 * Never through a chat: a key, an OAuth code, a bot's token or a Slack webhook URL. Every way
 * in asks this, and ends its own refusal with where it was (the editor adds why a title may
 * already have leaked it). What to tell the human, or null.
 */
export function refusal(said: string): string | null {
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
  return null;
}

/** A command that needs what a company server does not hold. */
const unavailable = (cmd: string): string => `${cmd} is not available on a company server yet`;

/** What `/learn` asks of the chat's developer, which has the conversation in its session. */
export const LEARN =
  "Turn what this conversation taught you about working in this repo into a skill, so the" +
  " next agent does not have to be told again{topic}. A skill is the file" +
  " `.claude/skills/<short-kebab-name>/SKILL.md`: YAML frontmatter with `name` and" +
  " `description` (one sentence saying when to use it), then the procedure as short steps" +
  " with the exact commands and paths. Only what was shown or confirmed in this" +
  " conversation, no general advice; if nothing here is worth keeping, say so and stop." +
  " First reply with the path and the whole file and ask me to confirm. Save it only" +
  " after I say yes: with your `save_skill` tool when you have one (your file tools are" +
  " refused under `.claude/`), else with your file tools. If a skill for this already" +
  " exists, show the change instead.";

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

type Say = (text: string) => Promise<void>;

/** What `Commands` needs of a chat app: its `/<name>` and what a user reads of it. */
export interface ChatCommand {
  readonly label: string;
  command(arg: string): Promise<string>;
}

/** `str.partition(" ")`. */
function partition(text: string): [string, string] {
  const i = text.indexOf(" ");
  return i < 0 ? [text, ""] : [text.slice(0, i), text.slice(i + 1)];
}

/** `str.split()`. */
const words = (text: string): string[] => text.split(/\s+/).filter(Boolean);

export class Commands {
  private readonly auth: ClaudeAuth;
  private readonly settings: Settings;
  private readonly context: Context;
  private readonly orch: Orchestrator;
  private readonly notify: (chat: string, text: string) => Promise<void>;
  private readonly reset: (channel: string) => void;
  private readonly inbox: Inbox | null;
  private readonly routines: Routines | null;
  private readonly steer: Steer | null;
  private readonly develop:
    | ((chat: string, text: string, kit: Toolkit | null) => Promise<void>)
    | null;
  private readonly log: UiLog | null;
  private readonly repo: string | null;
  private readonly chats: ReadonlyMap<string, ChatCommand>;
  private readonly editor: boolean;

  /**
   * `say(chat, text)` answers in that chat; `reset(channel)` drops its transcript;
   * `inbox` and `routines`: null on a company server (it would hold every user's mailbox
   * sign-in; a routine needs the repo on this disk); `chats` = the chat apps by name (none
   * there: a bot per user);
   * `develop(chat, text, kit)` has that chat's developer do `text` with those tools;
   * `log` is what /search reads; `repo` names the memory /memory shows (null on a
   * company server: its files are on the server, the web UI shows them); `editor`: typed
   * in VS Code, where the words that point at the web UI point at a command instead.
   */
  constructor(
    auth: ClaudeAuth,
    settings: Settings,
    context: Context,
    orch: Orchestrator,
    say: (chat: string, text: string) => Promise<void>,
    reset: (channel: string) => void,
    opts: {
      inbox?: Inbox | null;
      routines?: Routines | null;
      steer?: Steer | null;
      develop?: ((chat: string, text: string, kit: Toolkit | null) => Promise<void>) | null;
      log?: UiLog | null;
      repo?: string | null;
      chats?: ReadonlyMap<string, ChatCommand>;
      editor?: boolean;
    } = {},
  ) {
    this.auth = auth;
    this.settings = settings;
    this.context = context;
    this.orch = orch;
    this.notify = say;
    this.reset = reset;
    this.inbox = opts.inbox ?? null;
    this.routines = opts.routines ?? null;
    this.steer = opts.steer ?? null;
    this.develop = opts.develop ?? null;
    this.log = opts.log ?? null;
    this.repo = opts.repo ?? null;
    this.chats = opts.chats ?? new Map();
    this.editor = opts.editor ?? false;
  }

  /**
   * `chat` = the lobby chat the command was typed in (/clear, /new, /compact act on
   * it; /approve and /reject answer its gates); `kit` = the editor's tools when it
   * was typed in one; `admin`: may run the `ADMIN` commands.
   */
  async run(text: string, chat = "", kit: Toolkit | null = null, admin = true): Promise<void> {
    const [cmd, arg] = partition(text.trim());
    const say: Say = (t) => this.notify(chat, t);

    try {
      const source = chatSource(chat, this.chats.keys());
      const origin = source === null ? undefined : this.chats.get(source);
      if (origin !== undefined && (cmd === "/logout" || this.appOf(cmd) !== undefined)) {
        // typed in an app's chat these would put a token on its servers or sign the harness out
        await say(`${cmd}: type it in the web UI (keys stay off ${origin.label})`);
      } else if (ADMIN.includes(cmd) && !admin) {
        await say(`${cmd} is for this server's admin`);
      } else if (cmd === "/approve" || cmd === "/reject") {
        await this.gate(cmd === "/approve", arg.trim(), chat, kit, say);
      } else if (cmd === "/flow") {
        await this.flow(arg.trim(), chat, kit, say);
      } else if (cmd === "/learn" && this.develop) {
        const topic = arg.trim() !== "" ? `: ${arg.trim()}` : "";
        await this.develop(
          chat,
          LEARN.replace("{topic}", () => topic),
          kit,
        );
      } else {
        await this.dispatch(cmd, arg.trim(), chat, kit, say);
      }
    } catch (e) {
      if (isAbort(e)) throw e;
      // surface CLI/auth problems to the human
      await say(`${cmd} failed: ${errorText(e)}`);
    }
  }

  /**
   * The explicit answer to a gate: no router, no guess. Without an id it means the
   * chat's only waiting gate.
   */
  private async gate(
    approved: boolean,
    arg: string,
    chat: string,
    kit: Toolkit | null,
    say: Say,
  ): Promise<void> {
    const [first, reason] = partition(arg);
    const waiting = this.orch
      .chatFeatures(chat)
      .filter((f) => waitingGate(f))
      .map((f) => f.id);
    const fid = first || (waiting.length === 1 ? waiting[0] : "");
    if (kit?.readonly && !this.orch.pinned) {
      await say(ASK_ONLY);
    } else if (!fid) {
      await say(
        `usage: /approve <feature> | /reject <feature> <what to change>; waiting: ` +
          `${waiting.join(", ") || "none"}`,
      );
    } else {
      const note = await this.orch.decide(fid, approved, {
        reason: reason.trim(),
        chat,
        editor: kit !== null,
      });
      await say(note ? `feature ${fid} ${note}` : `feature ${fid} is not waiting at a gate`);
    }
  }

  /** `/flow`: the flows the repo declares. `/flow <name> <request>`: a feature on one. */
  private async flow(arg: string, chat: string, kit: Toolkit | null, say: Say): Promise<void> {
    const [name, rest] = partition(arg);
    const request = rest.trim();
    if (!name) {
      let flows = this.orch.flows();
      if (!flows.has("default")) {
        flows = new Map([["default (built in)", new Flow()], ...flows]);
      }
      const lines = [...flows].map(([n, f]) => `- ${n}: ${f}`).join("\n");
      await say(
        `flows (declared in ${checks.FILE}; \`/flow <name> <request>\` starts a feature` +
          ` on one):\n${lines}`,
      );
    } else if (kit?.readonly) {
      await say(ASK_ONLY);
    } else if (!request) {
      await say("usage: /flow | /flow <name> <request>");
    } else {
      const fid = await this.orch.startFeature(request, { chat, editor: kit !== null, flow: name });
      await say(`feature ${fid} started on the ${name} flow: ${request.slice(0, 80)}`);
    }
  }

  /** Never echoes `arg`: for `api` it is the key. Commands are not logged. */
  private async login(arg: string, say: Say): Promise<void> {
    const [method, key] = partition(arg);
    if (method === "api") {
      await this.auth.setApiKey(key);
      await say("using your Anthropic API key (billed per token); subscription signed out");
    } else if (method === "subscription") {
      this.auth.dropApiKey();
      const s = await this.auth.status();
      if (s.loggedIn) {
        await say(`using the subscription as ${s.email || "this account"}`);
        return;
      }
      const url = await this.auth.startLogin();
      await say(`Open this link, sign in, then paste the code in the login box:\n${url}`);
    } else {
      await say("usage: /login subscription | /login api <key> (only one is active)");
    }
  }

  private async dispatch(
    cmd: string,
    arg: string,
    chat: string,
    kit: Toolkit | null,
    say: Say,
  ): Promise<void> {
    switch (cmd) {
      case "/login":
        return this.login(arg, say);
      case "/code": {
        const s = await this.auth.submitCode(arg);
        const who = s.email || s.authMethod;
        return say(s.loggedIn ? `logged in as ${who}` : `login failed: ${pyValue(s)}`);
      }
      case "/status":
        return say(describe(await this.auth.status()));
      case "/logout":
        return say(await this.auth.logout());
      case "/agents": {
        const [sub, role] = partition(arg);
        if (sub === "copy") {
          const dst = this.orch.roster.copyTemplate(role.trim());
          return say(`copied to ${dst}: edit SOUL.md / BEHAVIOR.md there; it is live now`);
        }
        return say(this.orch.roster.describe());
      }
      case "/settings":
        return this.settingsCmd(words(arg), say);
      case "/clear": {
        const roles = this.context.clear(chat);
        this.reset(chat);
        return say(`chat cleared: history + context (${roles.join(", ") || "none"})`);
      }
      case "/new": {
        const roles = this.context.new(chat);
        return say(`fresh session for ${roles.join(", ") || "nobody (none open)"}`);
      }
      case "/compact": {
        const roles = this.context.compact(chat);
        return say(roles.length > 0 ? `compacting ${roles.join(", ")}…` : "no open session");
      }
      case "/delete": {
        if (!arg) return say("usage: /delete <feature id>");
        this.context.clear(arg);
        const restarted = await this.orch.delete(arg);
        this.reset(arg);
        return say(`${arg}: ${restarted ? "wiped and restarted, cost 0" : "wiped"}`);
      }
      case "/inbox":
        if (this.inbox === null) return say(unavailable(cmd));
        return say(this.inboxHint(arg, chat, await this.inbox.command(arg)));
      case "/routine":
        if (this.routines === null) return say(unavailable(cmd));
        return say(await this.routines.command(arg));
      case "/steer":
        return this.steerCmd(arg, chat, kit, say);
      case "/stats":
        return say(stats.report(this.orch));
      case "/search":
        if (this.log) return say(this.search(this.log, arg));
        return say(HELP);
      case "/memory":
        return say(this.memory(arg));
      default: {
        const app = this.appOf(cmd);
        if (app !== undefined) return say(await app.command(arg));
        // a chat app's command with no such app here: a company server has none
        const isApp = COMMANDS.some(([name, args]) => name === cmd && args === APP_ARGS);
        return say(isApp ? unavailable(cmd) : HELP);
      }
    }
  }

  /** The chat app a `/<name>` command names, if one is here. */
  private appOf(cmd: string): ChatCommand | undefined {
    return cmd.startsWith("/") ? this.chats.get(cmd.slice(1)) : undefined;
  }

  /**
   * `/steer`: the report; `/steer apply <n>` has the developer put one proposal into the
   * repo (the memory notes it first).
   */
  private async steerCmd(arg: string, chat: string, kit: Toolkit | null, say: Say): Promise<void> {
    const [sub, ...n] = words(arg);
    if (this.steer && !arg) return say(await this.steer.report());
    if (!this.steer || !this.develop || sub !== "apply") return say(STEER_USAGE);
    if (kit?.readonly) return say(ASK_ONLY);
    if (n.length !== 1) return say(STEER_USAGE);
    const p = this.steer.proposal(n[0]);
    if (this.orch.memory) {
      const file = p.kind === "rule" ? "CLAUDE.md" : checks.FILE;
      this.orch.memory.steered(p.kind, p.problem, p.proposal, file);
    }
    await this.develop(chat, this.steer.request(n[0]), kit);
  }

  /**
   * The inbox says what happened; where to fetch depends on where the human typed: the web UI
   * has a button, VS Code and the chat apps only the command. Only the replies that chose a
   * mailbox get it.
   */
  private inboxHint(arg: string, chat: string, reply: string): string {
    const [head] = words(arg);
    if ((head !== "mock" && head !== "login") || !reply.startsWith("inbox:")) return reply;
    const button = !this.editor && chatSource(chat, this.chats.keys()) === "web";
    return `${reply} ${button ? "Fetch now in Settings › Connections." : "Fetch now with /inbox."}`;
  }

  /** The log's lines holding `q`, newest first, each with the chat it is in. */
  private search(log: UiLog, q: string): string {
    if ([...q].length < 2) return "usage: /search <text> (2 characters or more)";
    const hits = log.search(q);
    if (hits.length === 0) return `${SEARCH}"${q}": nothing`;
    const titles = new Map(log.chats(this.chats.keys()).map((c) => [c.id, c.title]));
    const rows = hits.map((h) => {
      const where = titles.get(h.channel) || `feature ${h.channel}`;
      const who = h.role || (h.type === "human" ? "you" : "note");
      return `- ${where.slice(0, 40)} · ${who}: ${words(h.text).join(" ")}`;
    });
    return `${SEARCH}"${q}": ${hits.length}, newest first\n${rows.join("\n")}`;
  }

  /**
   * `/memory`: the team's facts in brief, and the auto memory's files as links the
   * editor opens (edit and save them there, every session reads them); `/memory <thing>`
   * shows its facts, `forget <id> [why]` retires one, `keep <id>` refuses a waiting
   * retirement, `rm <id|file.md>` deletes one,
   * `export` writes an Obsidian vault.
   */
  private memory(arg: string): string {
    const g = this.orch.memory;
    const [sub, restRaw] = partition(arg.trim());
    const rest = restRaw.trim();
    // ponytail: ASCII digits only; Python's `\d` and int() also take other Unicode digits
    const fact = /^#?([0-9]+)$/.exec(rest);
    if (sub === "rm" && !fact) {
      if (this.repo === null) {
        return "the agents' memory is on the server here: read and edit it in the web UI";
      }
      const file = memoryFile(this.repo, rest);
      if (file === null || !isFile(file)) {
        return `no memory file ${pyRepr(rest)} (/memory lists them)`;
      }
      unlinkSync(file);
      return `deleted ${path.basename(file)}`;
    }
    if (g === null && arg.trim()) return "memory is not available here";
    if (sub === "rm" && g) {
      return fact ? g.rm(Number(fact[1])).text : "usage: /memory rm <id|file.md>";
    }
    if (sub === "forget" && g) {
      const m = /^#?([0-9]+)\s*(.*)$/s.exec(rest);
      return m ? g.humanForget(Number(m[1]), m[2]).text : "usage: /memory forget <id> [why]";
    }
    if (sub === "keep" && g) {
      return fact ? g.keep(Number(fact[1])) : "usage: /memory keep <id>";
    }
    if (sub === "apply" && g) {
      return /^[0-9]+$/.test(rest) ? g.apply(Number(rest)) : "usage: /memory apply <n>";
    }
    if (sub === "export" && g) {
      if (this.repo === null) return "the vault is not written on a company server";
      const folder = path.join(projectDir(this.repo), "vault");
      return (
        `wrote ${exportVault(g, folder)} pages to ${folder}: open that folder as a vault in ` +
        "Obsidian (Open folder as vault) to see the graph"
      );
    }
    if (arg.trim() && g) return g.show(arg);
    if (this.repo === null) {
      if (g) return g.overview();
      return "the agents' memory is on the server here: read and edit it in the web UI";
    }
    const files = memoryFiles(this.repo);
    if (g === null && files.length === 0) {
      return "no memory yet: the agents write it as they learn about this project and you";
    }
    const links = files.map((f) => `- [${path.basename(f)}](${asUri(f)})`).join("\n");
    if (g === null) {
      return `the agents' memory of this project:\n${links}\nopen one to edit it, or /memory rm it`;
    }
    return (
      g.overview() +
      (files.length > 0
        ? `\nthe auto memory's files (open one to edit it, or /memory rm it):\n${links}`
        : "")
    );
  }

  /** /settings | /settings <role> <model> [effort] | /settings <role> default */
  private async settingsCmd(parts: string[], say: Say): Promise<void> {
    const s = this.settings;
    const roles: string[] = Object.values(Role);
    if (parts.length === 0) {
      await say(s.describe());
    } else if (parts[0] === "cache") {
      const ttl = parts.length > 1 ? parts[1] : "";
      if (![...TTLS, "default"].includes(ttl)) {
        await say("usage: /settings cache 1h | 5m | default (Claude Code's own choice)");
      } else {
        s.setCacheTtl(ttl === "default" ? null : ttl);
        await say(s.describe());
      }
    } else if (!roles.includes(parts[0]) && !CREW.some((c) => c.name === parts[0])) {
      const crew = CREW.map((c) => c.name).join(", ");
      await say(`unknown role ${parts[0]}; roles: ${roles.join(", ")}; subagents: ${crew}`);
    } else if (parts.length === 1 || parts[1] === "default") {
      s.set(parts[0], null);
      await say(`${parts[0]}: back to the composer's model`);
    } else if (parts.length > 2 && !(EFFORTS as readonly string[]).includes(parts[2])) {
      await say(`effort must be one of ${EFFORTS.join(", ")}`);
    } else if (
      isCodex(parts[1]) &&
      (CODER_ROLES.has(parts[0] as Role) || !roles.includes(parts[0]))
    ) {
      const readers = roles.filter((r) => !CODER_ROLES.has(r as Role)).join(", ");
      await say(`codex only reads here, it never writes: one of ${readers}`);
    } else {
      s.set(parts[0], parts[1], parts.length > 2 ? parts[2] : null);
      await say(s.describe());
    }
  }
}

/** What the Models tab shows: every role and subagent with its override, and the choices. */
export function settingsStatus(s: Settings): {
  roles: {
    name: string;
    subagent: boolean;
    codex: boolean;
    model: string | null;
    effort: string | null;
  }[];
  models: string[];
  efforts: string[];
  cache: string | null;
} {
  const row = (name: string, subagent: boolean) => {
    const { model, effort } = s.role(name);
    return { name, subagent, codex: !subagent && !CODER_ROLES.has(name as Role), model, effort };
  };
  return {
    roles: [
      ...Object.values(Role).map((r) => row(r, false)),
      ...CREW.map((c) => row(c.name, true)),
    ],
    models: Object.values(ALIASES),
    efforts: [...EFFORTS],
    cache: s.cacheTtl(),
  };
}

/** Python's `str` of the dict `/code` reports on a failed login (JSON values only). */
// biome-ignore lint/suspicious/noExplicitAny: the CLI's JSON status
function pyValue(x: any): string {
  if (x === null || x === undefined) return "None";
  if (x === true) return "True";
  if (x === false) return "False";
  if (typeof x === "string") return pyRepr(x);
  if (Array.isArray(x)) return `[${x.map(pyValue).join(", ")}]`;
  if (typeof x === "object") {
    return `{${Object.entries(x)
      .map(([k, v]) => `${pyRepr(k)}: ${pyValue(v)}`)
      .join(", ")}}`;
  }
  return String(x);
}

/** `Path.resolve().as_uri()`. */
function asUri(p: string): string {
  let real = path.resolve(p);
  try {
    real = realpathSync.native(real);
  } catch {
    // a path that is not there keeps its resolved spelling
  }
  return pathToFileURL(real).href;
}
