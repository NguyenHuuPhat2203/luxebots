export type PlanTask = { id: string; role: string; depends_on: string[]; status: "pending" | "running" | "review" | "done" };
export type Feature = {
  id: string;
  /** The spec's title once there is one, else the start of the request. */
  title: string;
  state: string;
  /** Why it stopped, when `state` is "halted". */
  halted: string;
  cost_usd: number;
  fix_round: number;
  model: string;
  effort: string;
  tasks: PlanTask[];
  /** The gate this feature waits at (the `change` gate included), else null. */
  waiting: { gate: string; task_id: string | null } | null;
  /** The lobby chat the feature answers to (started or last decided there), else null. */
  chat: string | null;
};
export type Role =
  | "business-analyst" | "ai-engineer" | "software-engineer" | "ui-engineer"
  | "quality-assurance" | "devops-engineer" | "tech-lead" | "router";
export const ROLES: Role[] = [
  "router", "tech-lead", "business-analyst", "ai-engineer", "software-engineer",
  "ui-engineer", "quality-assurance", "devops-engineer",
];
/** The models a person picks from (= src/settings.ts ALIASES): `id` is what a request carries, `alias` what a `/routine` line takes. */
export const MODELS = [
  { id: "claude-sonnet-5-5", alias: "sonnet", label: "sonnet 5.5" },
  { id: "claude-opus-5-5", alias: "opus", label: "opus 5.5" },
  { id: "claude-haiku-5-5", alias: "haiku", label: "haiku 5.5" },
];
export const EFFORTS = ["auto", "low", "medium", "high"];
/** Last RateLimitEvent from the Claude CLI (subscription quota), any agent. */
export type RateLimit = { status: "allowed" | "allowed_warning" | "rejected"; type?: string; utilization?: number; resets_at?: number };
/** `id` = server log row; absent on `state` and `delta` (not persisted). */
export type Msg =
  | { type: "state"; feature_id: string; state: string; cost_usd: number; chat: string | null; id?: number } // every feature event; chat = the lobby chat that owns it
  | { type: "notify"; feature_id: string; text: string; at?: number; id?: number } // `at` (unix s): a notification, listed by the bell
  | { type: "reset"; feature_id: string; id?: number } // /clear or /delete: drop that channel's transcript
  | { type: "project"; feature_id: string; repo: string; id?: number } // web UI switched repo: reload
  | { type: "human"; feature_id: string; text: string; told?: boolean; id?: number } // told: typed while the chat's developer worked, it read it then
  | { type: "ask"; feature_id: string; gate: string; text: string; task_id: string | null; data?: object | null; id?: number }
  | { type: "decision"; feature_id: string; gate: string; task_id: string | null; approved: boolean; id?: number } // a human answered a gate, from anywhere
  | {
      type: "trace";
      feature_id: string;
      role: string;
      kind: "delta" | "text" | "tool_use" | "tool_result" | "diff" | "result" | "rate_limit" | "task";
      text: string;
      tool?: string;
      input?: unknown;
      /** tool call id (tool_use / tool_result / task); `parent` = the Agent call a subagent step ran inside */
      call?: string | null;
      parent?: string | null;
      id?: number;
    };
export type Trace = Extract<Msg, { type: "trace" }>;
/** One row of GET /api/chats: `""` is the default web chat, `web:<8hex>` extra web chats, `vscode:<8hex>` Copilot conversations, `<app>:<chat>` the chats of a chat app (`telegram:<chat>[-<topic>]`, `discord:<channel>`), `FEEDS` the notes the harness posts on its own. */
export type Chat = { id: string; title: string; updated: number; cost_usd: number; source: string };
/** The chat the inbox posts to (= src/inbox.ts INBOX_CHAT). */
export const INBOX = "web:inbox";
/** The chat the routines post to (= src/routines.ts ROUTINES_CHAT). */
export const ROUTINES = "web:routines";
/** Chats whose dated notes are notifications (the bell lists them). */
export const FEEDS: readonly string[] = [INBOX, ROUTINES];
/** Subagents the lobby's developer may spawn (= agents.CREW). */
export const CREW: readonly string[] = ["review", "test"];
/** One bot connection, as GET /api/connections says it. Never holds the token. Ids are strings. */
export type Status = {
  app: string; // the name `/api/connections/<app>` and `/<app>` use
  label: string; // what a user reads: "Telegram"
  connected: boolean;
  name: string;
  link: string;
  on: boolean;
  reports: boolean;
  error: string;
  allow: { id: string; name: string }[];
  requests: { id: string; name: string; text: string; at: number }[]; // `at`: unix s
};
export type Connections = Record<string, Status>;

/** The Settings sheet's tabs, in order. */
export const TABS = ["account", "models", "connections", "routines", "scorecard"] as const;
export type Tab = (typeof TABS)[number];
export const TAB_NAMES: Record<Tab, string> = { account: "Account", models: "Models", connections: "Connections", routines: "Routines", scorecard: "Scorecard" };
/** What each tab asks the server first: 403 (not an admin) or 404 (not on a company server) hides the tab. */
export const PROBE: Partial<Record<Tab, string>> = { account: "/api/account", models: "/api/settings", routines: "/api/routines" };
/** A bare command that opens its UI instead of being sent (Enter and the palette both read this one table).
 *  `/command arguments` is never in it: that is sent and run as before. */
export type Opens = Tab | "search" | "memory";
export const OPENS: Readonly<Record<string, Opens>> = {
  "/status": "account",
  "/login": "account",
  "/settings": "models",
  "/telegram": "connections",
  "/discord": "connections",
  "/inbox": "connections",
  "/routine": "routines",
  "/stats": "scorecard",
  "/steer": "scorecard",
  "/search": "search",
  "/memory": "memory",
};

/** GET /api/account (admin only on a company server). Never holds a key. */
export type Account = { logged_in: boolean; method: "subscription" | "api key" | "none"; email: string; rate_limit: RateLimit | null };
/** GET /api/settings (admin only): one row per role and subagent, and the choices. */
export type RoleSetting = { name: string; subagent: boolean; codex: boolean; model: string; effort: string };
export type Settings = { roles: RoleSetting[]; models: string[]; efforts: string[]; cache: string };
/** GET /api/inbox (personal install). `source`: "graph" (Microsoft), "mock" or "" (not set up). `slack`: whether a webhook is set, never its URL. */
export type Inbox = { source: "graph" | "mock" | ""; owner: string; on: boolean; digest_at: string; interval_s: number; keep_days: number; skip: string[]; slack: boolean; cost_usd: number };
/** One row of GET /api/routines (personal install). `last_run`, `next_run`: local "YYYY-MM-DDTHH:MM:SS"; `next_run` null while paused. */
export type Routine = { id: string; kind: "custom" | "cleanup" | "report" | "news" | "memory"; when: string; model: string; prompt: string; slack: boolean; paused: boolean; last_run: string; next_run: string | null; cost_usd: number };
/** The numbers behind /stats (= src/stats.ts Scorecard). */
export type Stats = {
  features: number; deployed: number; halted: number; open: number; cost_usd: number;
  first_answers: { who: string; gate: string; signed: number; asked: number }[];
  without_human: { by: string; count: number }[];
  cost_per_change: number | null; changes_approved: number; changes_sent_back: number;
  deployed_means: { cost_usd: number; fix_rounds: number; median_s: number } | null;
  failed_checks: { name: string; count: number }[];
  weeks: { week: string; started: number; deployed: number; signed_first_pct: number | null; avg_cost_usd: number | null }[];
  cache: Record<string, number>;
};
export type Proposal = { n: number; kind: "rule" | "check"; problem: string; seen: number; proposal: string };
/** GET /api/scorecard. */
export type ScorecardBody = { stats: Stats | null; steer: Proposal[] };
