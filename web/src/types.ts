import type { StatusBody } from "../../src/wire.ts";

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
/** The models a person picks from (= src/settings.ts ALIASES): `id` is what a request carries, `alias` what a `/routine` line takes. */
export const MODELS = [
  { id: "claude-sonnet-5-5", alias: "sonnet", label: "sonnet 5.5" },
  { id: "claude-opus-5-5", alias: "opus", label: "opus 5.5" },
  { id: "claude-haiku-5-5", alias: "haiku", label: "haiku 5.5" },
];
export const EFFORTS = ["auto", "low", "medium", "high"];
/** `id` = server log row; absent on `state` and `delta` (not persisted). */
export type Msg =
  | {
      type: "state";
      feature_id: string;
      state: string;
      cost_usd: number;
      chat: string | null;
      id?: number;
    } // every feature event; chat = the lobby chat that owns it
  | { type: "notify"; feature_id: string; text: string; at?: number; id?: number } // `at` (unix s): a notification, listed by the bell
  | { type: "reset"; feature_id: string; id?: number } // /clear or /delete: drop that channel's transcript
  | { type: "project"; feature_id: string; repo: string; id?: number } // web UI switched repo: reload
  | { type: "human"; feature_id: string; text: string; told?: boolean; id?: number } // told: typed while the chat's developer worked, it read it then
  | {
      type: "ask";
      feature_id: string;
      gate: string;
      text: string;
      task_id: string | null;
      data?: object | null;
      id?: number;
    }
  | {
      type: "decision";
      feature_id: string;
      gate: string;
      task_id: string | null;
      approved: boolean;
      id?: number;
    } // a human answered a gate, from anywhere
  | {
      type: "trace";
      feature_id: string;
      role: string;
      kind:
        | "delta"
        | "text"
        | "tool_use"
        | "tool_result"
        | "diff"
        | "result"
        | "rate_limit"
        | "task";
      text: string;
      tool?: string;
      input?: unknown;
      /** tool call id (tool_use / tool_result / task); `parent` = the Agent call a subagent step ran inside */
      call?: string | null;
      parent?: string | null;
      id?: number;
    };
export type Trace = Extract<Msg, { type: "trace" }>;
/** What the `input` of a `tool_use` of the `Agent` tool carries. */
export type AgentInput = { subagent_type?: string; description?: string };
/** What the `input` of a `task` line (the CLI's subagent progress) carries. */
export type TaskInput = {
  status?: string;
  last_tool?: string;
  total_tokens?: number;
  duration_ms?: number;
  tool_uses?: number;
};
/** What the `input` of a `result` (a turn's end) or a `tool_result` carries. */
export type ResultInput = {
  cost_usd?: number;
  duration_ms?: number;
  is_error?: boolean;
  tokens?: number;
  async?: boolean;
};
/** What GET /api/status says about the requester: the project their UI shows, the ones they
 *  can switch to, and (company server) who they are; `user: ""` is a personal install. */
export type Me = Pick<StatusBody, "repo" | "repos" | "user">;
/** The chat the inbox posts to (= src/inbox.ts INBOX_CHAT). */
export const INBOX = "web:inbox";
/** The chat the routines post to (= src/routines.ts ROUTINES_CHAT). */
export const ROUTINES = "web:routines";
/** Chats whose dated notes are notifications (the bell lists them). */
export const FEEDS: readonly string[] = [INBOX, ROUTINES];
/** Subagents the lobby's developer may spawn (= agents.CREW). */
export const CREW: readonly string[] = ["review", "test"];

/** The Settings sheet's tabs, in order. */
export const TABS = ["account", "models", "connections", "routines", "scorecard"] as const;
export type Tab = (typeof TABS)[number];
export const TAB_NAMES: Record<Tab, string> = {
  account: "Account",
  models: "Models",
  connections: "Connections",
  routines: "Routines",
  scorecard: "Scorecard",
};
/** The tabs only an admin has (`ADMIN` commands on the server); a company server answers anyone else 403. */
const ADMIN_TABS: readonly Tab[] = ["account", "models"];
/** The one tab still asked of the server: it answers 404 on a company server, which has no routines. */
export const ROUTINES_PROBE = "/api/routines";
/** The tabs to hide: the admin's ones for anyone else (`StatusBody.admin`), Routines once its probe said it is not here. */
export function hiddenTabs(admin: boolean, noRoutines: boolean): Tab[] {
  const out: Tab[] = admin ? [] : [...ADMIN_TABS];
  if (noRoutines) out.push("routines");
  return out;
}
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
