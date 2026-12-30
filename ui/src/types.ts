import type { ChannelMessage, MailboxKind, StatusBody, TraceInput } from "../../src/core/wire.ts";

export type Role =
  | "business-analyst"
  | "ai-engineer"
  | "software-engineer"
  | "ui-engineer"
  | "quality-assurance"
  | "devops-engineer"
  | "tech-lead"
  | "router";
export const ROLES: Role[] = [
  "router",
  "tech-lead",
  "business-analyst",
  "ai-engineer",
  "software-engineer",
  "ui-engineer",
  "quality-assurance",
  "devops-engineer",
];
/** The ones with a face: every role but the router, which nobody sees. */
export const TEAM = ROLES.filter((r) => r !== "router");
/** The short names a `/routine` line takes for the newest model of each (= ALIASES in src/core/domain.ts). */
export const ALIASES = ["sonnet", "opus", "haiku"];
/** `auto` (the router chooses), then the efforts of EFFORTS in src/core/domain.ts. */
export const EFFORT_PICKS = ["auto", "low", "medium", "high", "xhigh", "max"];
/** The prompt cache lifetimes: `default`, then TTLS of src/core/domain.ts. */
export const CACHES = ["default", "5m", "1h"];
/** What the Models tab offers for `/settings cost` (USD) and `/settings parallel`; the command takes any. */
export const COSTS = ["default", "5", "10", "20", "50", "100", "200"];
export const DAILIES = ["5", "10", "20", "50", "100", "200"];
export const PARALLELS = ["default", "1", "2", "3", "4", "6", "8"];
/** What `/settings approval` takes (= APPROVALS in src/core/domain.ts), the recommended one first: its name, and what
 *  the line under a new task says of it. */
export const APPROVALS = [
  {
    mode: "exec",
    name: "Ask before commands",
    says: "It asks you before it runs a command.",
  },
  {
    mode: "always-ask",
    name: "Ask before everything",
    says: "It asks you before each file and each command.",
  },
  {
    mode: "yolo",
    name: "Do not ask",
    says: "It runs commands without asking.",
  },
] as const;
/** The model and effort the composer holds, sent with every line typed: "" is the default (`models.ts`), `auto` leaves it to the router. */
export type ModelPick = { model: string; effort: string };
/** Who a new task goes to (`Mode` of src/chat/lobby.ts): the developer alone, the developer as a data analyst, or the whole team. */
export type Mode = "one" | "analysis" | "team";
/** Where a new task of one agent works: in a copy of the code of its own, or in the project's folder. */
export type TaskLocation = "copy" | "folder";
/** A trace line of the channel. */
export type TraceMessage = Extract<ChannelMessage, { type: "trace" }>;
/** What the `input` of a `tool_use` of the `Agent` tool carries. */
export type AgentInput = Pick<TraceInput, "subagent_type" | "description">;
/** What the `input` of a `task` line (the CLI's subagent progress) carries. */
export type TaskInput = Pick<
  TraceInput,
  "status" | "lastTool" | "totalTokens" | "durationMs" | "toolUses"
>;
/** What the `input` of a `result` (a turn's end) or a `tool_result` carries; `async` is a background agent's ack. */
export type ResultInput = Pick<
  TraceInput,
  "costUsd" | "durationMs" | "isError" | "tokens" | "contextTokens" | "contextWindow" | "async"
>;
/** How a subagent, a shell or a Task block stands: `stopped` is one a human or the CLI ended by hand (killed or stopped), or whose turn was stopped. */
export type RunState = "running" | "done" | "failed" | "stopped";
/** What GET /api/status says about the requester: the project their UI shows, the ones they
 *  can switch to, and (company server) who they are; `user: ""` is a personal install. */
export type Me = Pick<StatusBody, "repo" | "repos" | "user">;
/** The chat the inbox posts to (= src/mail/inbox.ts INBOX_CHAT). */
export const INBOX = "web:inbox";
/** The chat the routines post to (= src/reports/routines.ts ROUTINES_CHAT). */
export const ROUTINES = "web:routines";
/** What each mailbox is called (= src/mail/mailboxes.ts LABEL). */
export const MAILBOX_NAMES: Readonly<Record<MailboxKind, string>> = {
  outlook: "Outlook",
  gmail: "Gmail",
  mock: "mock",
};
/** Chats whose dated notes are notifications (the bell lists them). */
export const FEEDS: readonly string[] = [INBOX, ROUTINES];
/** Subagents the lobby's developer may spawn (= agents.CREW). */
export const CREW_NAMES: readonly string[] = ["review", "test"];

/** The Settings sheet's tabs, in order. */
export const TABS = ["account", "models", "connections", "routines", "scorecard"] as const;
export type SettingsTab = (typeof TABS)[number];
export const TAB_NAMES: Record<SettingsTab, string> = {
  account: "Account",
  models: "Models",
  connections: "Connections",
  routines: "Routines",
  scorecard: "Scorecard",
};
/** The tabs only an admin has (`ADMIN` commands on the server); a company server answers anyone else 403. */
const ADMIN_TABS: readonly SettingsTab[] = ["account", "models"];
/** The tabs to hide: the admin's ones for anyone else, Routines on a server that has none (`StatusBody.admin`, `.routines`). */
export function hiddenTabs(admin: boolean, routines: boolean): SettingsTab[] {
  const out: SettingsTab[] = admin ? [] : [...ADMIN_TABS];
  if (!routines) out.push("routines");
  return out;
}
/** A bare command that opens its UI instead of being sent (Enter and the palette both read this one table).
 *  `/command arguments` is never in it: that is sent and run as before. */
export type Opens = SettingsTab | "search" | "memory";
export const OPENS: Readonly<Record<string, Opens>> = {
  "/status": "account",
  "/login": "account",
  "/settings": "models",
  "/telegram": "connections",
  "/discord": "connections",
  "/slack": "connections",
  "/inbox": "connections",
  "/routine": "routines",
  "/stats": "scorecard",
  "/retro": "scorecard",
  "/search": "search",
  "/memory": "memory",
};

/** Commands whose arguments are a choice (`/login` and `/settings` are tabs of Settings now): picking one in the palette opens this box, one
 *  list per step (↑↓, Enter, Esc back) like a CLI menu. Each path ends in one plain command. */
export const COMMAND_BOXES = ["/agents", "/delete", "/approve", "/reject"] as const;
export type Box = (typeof COMMAND_BOXES)[number];
