import type { Effort, Role } from "../../src/core/domain.ts";
import type {
  Approval,
  ChannelMessage,
  MailboxKind,
  StatusBody,
  TraceInput,
} from "../../src/core/wire.ts";

export type { Role };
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
export const TEAM: Role[] = ROLES.filter((role) => role !== "router");
export const ALIASES: string[] = ["sonnet", "opus", "haiku"];
export const EFFORT_PICKS: string[] = [
  "auto",
  ...(["low", "medium", "high", "xhigh", "max"] satisfies Effort[]),
];
export const CACHES: string[] = ["default", "5m", "1h"];
export const COSTS: string[] = ["default", "5", "10", "20", "50", "100", "200"];
export const DAILIES: string[] = ["5", "10", "20", "50", "100", "200"];
export const PARALLELS: string[] = ["default", "1", "2", "3", "4", "6", "8"];
type ApprovalChoice = { readonly mode: Approval; readonly name: string; readonly says: string };
export const APPROVALS: readonly ApprovalChoice[] = [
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
];
export type ModelPick = { model: string; effort: string };
export type Mode = "one" | "analysis" | "team";
export type TaskLocation = "copy" | "folder";
export type TraceMessage = Extract<ChannelMessage, { type: "trace" }>;
export type AgentInput = Pick<TraceInput, "subagent_type" | "description">;
export type TaskInput = Pick<
  TraceInput,
  "status" | "lastTool" | "totalTokens" | "durationMs" | "toolUses"
>;
export type ResultInput = Pick<
  TraceInput,
  "costUsd" | "durationMs" | "isError" | "tokens" | "contextTokens" | "contextWindow" | "async"
>;
export type RunState = "running" | "done" | "failed" | "stopped";
type ProjectAccess = Pick<StatusBody, "project" | "projects" | "user">;
export type { ProjectAccess as Me };
export const INBOX = "web:inbox";
export const ROUTINES = "web:routines";
export const MAILBOX_NAMES: Readonly<Record<MailboxKind, string>> = {
  outlook: "Outlook",
  gmail: "Gmail",
  mock: "mock",
};
export const FEEDS: readonly string[] = [INBOX, ROUTINES];
export const CREW_NAMES: readonly string[] = ["review", "test"];

export const TABS: readonly ["account", "models", "connections", "routines", "scorecard"] = [
  "account",
  "models",
  "connections",
  "routines",
  "scorecard",
];
export type SettingsTab = (typeof TABS)[number];
export const TAB_NAMES: Record<SettingsTab, string> = {
  account: "Account",
  models: "Models",
  connections: "Connections",
  routines: "Routines",
  scorecard: "Scorecard",
};
const ADMIN_TABS: readonly SettingsTab[] = ["account", "models"];
export function hiddenTabs(admin: boolean, routines: boolean): SettingsTab[] {
  const hidden: SettingsTab[] = admin ? [] : [...ADMIN_TABS];
  if (!routines) hidden.push("routines");
  return hidden;
}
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

export const COMMAND_BOXES: readonly ["/agents", "/delete", "/approve", "/reject"] = [
  "/agents",
  "/delete",
  "/approve",
  "/reject",
];
export type CommandBoxName = (typeof COMMAND_BOXES)[number];
