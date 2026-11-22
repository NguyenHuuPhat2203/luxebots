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
export const MODELS = [
  { id: "auto", label: "auto" },
  { id: "claude-sonnet-5-5", label: "sonnet 5.5" },
  { id: "claude-opus-5-5", label: "opus 5.5" },
  { id: "claude-haiku-5-5", label: "haiku 5.5" },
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
/** One row of GET /api/chats: `""` is the default web chat, `web:<8hex>` extra web chats, `vscode:<8hex>` Copilot conversations, `telegram:<chat>[-<topic>]` Telegram chats, `discord:<channel>` Discord DMs, `FEEDS` the notes the harness posts on its own. */
export type Chat = { id: string; title: string; updated: number; cost_usd: number; source: "web" | "vscode" | "telegram" | "discord" };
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
  app: "telegram" | "discord";
  connected: boolean;
  name: string;
  link: string;
  on: boolean;
  reports: boolean;
  error: string;
  allow: { id: string; name: string }[];
  requests: { id: string; name: string; text: string; at: number }[]; // `at`: unix s
};
export type Connections = Record<Status["app"], Status>;
