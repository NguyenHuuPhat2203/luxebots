/**
 * What the server answers the web UI with: the shape of each JSON body, one place for both
 * sides (`web/src` imports these as types; the server's handlers and `status()` methods
 * return them). Types only: no value, no import.
 */

/** Last RateLimitEvent from the Claude CLI (subscription quota), any agent. */
export interface RateLimit {
  status: "allowed" | "allowed_warning" | "rejected";
  type?: string | null;
  utilization?: number | null;
  resets_at?: number | null;
}

export interface TaskSummary {
  id: string;
  role: string;
  depends_on: string[];
  status: "pending" | "running" | "review" | "done";
}

/** One row of GET /api/features. */
export interface FeatureSummary {
  id: string;
  /** The spec's title once there is one, else the start of the request. */
  title: string;
  state: string;
  /** Why it stopped, when `state` is "halted". */
  halted: string;
  /** The gate this feature waits at (the `change` gate included), else null. */
  waiting: { gate: string; task_id: string | null } | null;
  /** The lobby chat the feature answers to (started or last decided there), else null. */
  chat: string | null;
  cost_usd: number;
  fix_round: number;
  model: string;
  effort: string;
  tasks: TaskSummary[];
  /** Claude Code session id per role: the raw conversation memory, resumed on every turn. */
  sessions: Record<string, string>;
}

/** GET /api/status: what the server says about the requester. `user: ""` is a personal install. */
export interface StatusBody {
  logged_in: boolean;
  rate_limit: RateLimit | null;
  /** The project their UI shows. */
  repo: string;
  /** The ones they can switch to. */
  repos: string[];
  user: string;
  /** May run the `ADMIN` commands; always true on a personal install. */
  admin: boolean;
}

/** One row of GET /api/chats: `""` is the default web chat, `web:<8hex>` extra web chats, `vscode:<8hex>` Copilot conversations, `<app>:<chat>` the chats of a chat app (`telegram:<chat>[-<topic>]`, `discord:<channel>`), `web:inbox` and `web:routines` the notes the harness posts on its own. `source` is null for a feature's channel. */
export interface Chat {
  id: string;
  /** Its first human line. */
  title: string;
  /** Unix s of its last dated line. */
  updated: number;
  cost_usd: number;
  source: string | null;
}

/** One row of GET /api/search: a /search hit, the line's channel and place, and a snippet of its text. */
export interface Hit {
  channel: string;
  id: number;
  type: string | null;
  role: string | null;
  kind: string | null;
  text: string;
  at: number | null;
}

/** One row of GET /api/commands: a slash command, its arguments (as typed, "" for none) and what it does. */
export type CommandRow = readonly [name: string, args: string, about: string];

/** One bot connection, as GET /api/connections says it. Never holds the token. Ids are strings. */
export interface BotStatus {
  /** The name `/api/connections/<app>` and `/<app>` use. */
  app: string;
  /** What a user reads: "Telegram". */
  label: string;
  connected: boolean;
  name: string;
  link: string;
  on: boolean;
  reports: boolean;
  error: string;
  allow: { id: string; name: string }[];
  /** `at`: unix s. */
  requests: { id: string; name: string; text: string; at: number }[];
}
export type Connections = Record<string, BotStatus>;

/** GET /api/account (admin only on a company server). Never holds a key. */
export interface AccountStatus {
  logged_in: boolean;
  method: "subscription" | "api key" | "none";
  email: string;
  rate_limit: RateLimit | null;
}

/** One role or subagent of GET /api/settings; `model`, `effort` null = the default. */
export interface RoleSetting {
  name: string;
  subagent: boolean;
  codex: boolean;
  model: string | null;
  effort: string | null;
}
/** GET /api/settings (admin only): one row per role and subagent, and the choices. */
export interface SettingsStatus {
  roles: RoleSetting[];
  models: string[];
  efforts: string[];
  /** The prompt cache's time to live, null = the default. */
  cache: string | null;
}

/** GET /api/inbox (personal install). `source`: "graph" (Microsoft), "mock" or "" (not set up). `slack`: whether a webhook is set, never its URL. */
export interface InboxStatus {
  source: "graph" | "mock" | "";
  owner: string;
  on: boolean;
  digest_at: string;
  interval_s: number;
  keep_days: number;
  skip: string[];
  slack: boolean;
  cost_usd: number;
}

export type RoutineKind = "custom" | "cleanup" | "report" | "news" | "memory";

/** One row of GET /api/routines (personal install). `last_run`, `next_run`: local "YYYY-MM-DDTHH:MM:SS"; `next_run` null while paused. */
export interface RoutineStatus {
  id: string;
  kind: RoutineKind;
  when: string;
  model: string;
  prompt: string;
  slack: boolean;
  paused: boolean;
  last_run: string;
  next_run: string | null;
  cost_usd: number;
}

/** The prompt cache across a project's agent runs. */
export interface CacheNumbers {
  runs: number;
  input: number;
  cache_read: number;
  cache_write: number;
  cache_write_1h: number;
  resumed: number;
  expired: number;
  rewritten: number;
  changed: number;
  /** only when an hour cache is judged; negative = it would cost */
  hour_net?: number;
}

/** The numbers behind /stats. */
export interface Scorecard {
  features: number;
  deployed: number;
  halted: number;
  open: number;
  cost_usd: number;
  first_answers: { who: string; gate: string; signed: number; asked: number }[];
  without_human: { by: string; count: number }[];
  cost_per_change: number | null;
  /** Approved / sent back change gates, behind `cost_per_change`. */
  changes_approved: number;
  changes_sent_back: number;
  deployed_means: { cost_usd: number; fix_rounds: number; median_s: number } | null;
  failed_checks: { name: string; count: number }[];
  weeks: {
    week: string;
    started: number;
    deployed: number;
    signed_first_pct: number | null;
    avg_cost_usd: number;
  }[];
  /** Null without usage. */
  cache: CacheNumbers | null;
}

/** One thing that keeps going wrong, with the rule or check that would stop it. */
export interface Proposal {
  problem: string;
  seen: number;
  kind: "rule" | "check";
  proposal: string;
}
/** A proposal as the last `/steer` report numbers it (`/steer apply <n>`). */
export interface ProposalRow extends Proposal {
  n: number;
}

/** GET /api/scorecard. */
export interface ScorecardBody {
  stats: Scorecard | null;
  steer: ProposalRow[];
}
