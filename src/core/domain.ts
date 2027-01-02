import { randomBytes } from "node:crypto";
import { InvalidValueError } from "../std/errors.ts";
import { isRecord } from "../std/values.ts";
import type {
  Approval,
  Effort as EffortName,
  MetricDefinition,
  Question,
  RateLimit,
  Role as RoleName,
  TraceKind,
} from "./wire.ts";

export type { Approval };

export function enumMember<T extends string>(
  kind: string,
  values: Record<string, T>,
  value: unknown,
): T {
  const member: T | undefined = Object.values(values).find((candidate) => candidate === value);
  if (member === undefined) {
    throw new InvalidValueError(`${JSON.stringify(value) ?? "nothing"} is not a ${kind}`);
  }
  return member;
}

export const Role = {
  BUSINESS_ANALYST: "business-analyst",
  AI_ENGINEER: "ai-engineer",
  SOFTWARE_ENGINEER: "software-engineer",
  UI_ENGINEER: "ui-engineer",
  QUALITY_ASSURANCE: "quality-assurance",
  DEVOPS_ENGINEER: "devops-engineer",
  TECH_LEAD: "tech-lead",
  ROUTER: "router",
} as const;
export type Role = RoleName;

export function asRole(value: unknown): Role {
  return enumMember("Role", Role, value);
}

export const ALIASES = ["sonnet", "opus", "haiku"] as const;
export type Alias = (typeof ALIASES)[number];
export const DEFAULT_MODEL: Alias = "sonnet";

export function asAlias(value: unknown): Alias | undefined {
  return ALIASES.find((a) => a === value);
}

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = EffortName;
export const DEFAULT_EFFORT: Effort = "medium";

export const KEBAB_CASE_NAME: RegExp = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const FEATURE_ID_BYTES: number = 4;
export const FEATURE_ID_PATTERN: string = `[0-9a-f]{${FEATURE_ID_BYTES * 2}}`;

export const AUTO = "auto" as const;

export function asEffort(value: unknown): Effort | null {
  return EFFORTS.find((e) => e === value) ?? null;
}

export const CACHE_TTLS = ["5m", "1h"] as const;
export type CacheTtl = (typeof CACHE_TTLS)[number];

export function asCacheTtl(value: unknown): CacheTtl | null {
  return CACHE_TTLS.find((t) => t === value) ?? null;
}

type ImageType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

export function asImageType(value: unknown): ImageType | null {
  return value === "image/jpeg" ||
    value === "image/png" ||
    value === "image/gif" ||
    value === "image/webp"
    ? value
    : null;
}

export const PDF = "application/pdf";

export interface Attachment {
  readonly mediaType: ImageType | typeof PDF;
  readonly data: string;
  readonly name?: string;
}

export interface Steer {
  readonly id: string;
  readonly text: string;
  readonly images: readonly Attachment[];
}

export const INSTRUCTION_READ: unique symbol = Symbol("instruction");

export interface AgentAssignment {
  readonly channel: string;
  readonly instruction: string;
  readonly cwd: string;
  readonly model: string;
  readonly effort: Effort;
  readonly images: readonly Attachment[];
}

export function newAgentTask(
  fields: Pick<AgentAssignment, "channel" | "instruction" | "cwd"> & Partial<AgentAssignment>,
): AgentAssignment {
  return { model: DEFAULT_MODEL, effort: DEFAULT_EFFORT, images: [], ...fields };
}

export interface SandboxPolicy {
  readonly allowedDomains: readonly string[];
  readonly deniedCommands: readonly string[];
}

export function newSandboxPolicy(fields: Partial<SandboxPolicy> = {}): SandboxPolicy {
  return {
    allowedDomains: [],
    deniedCommands: [
      ...[
        "push",
        "commit",
        "reset",
        "checkout",
        "switch",
        "restore",
        "stash",
        "rebase",
        "merge",
        "clean",
      ].map((command) => `Bash(git ${command}*)`),
      "Bash(rm -r*)",
      "Bash(rm -fr*)",
      "Bash(sudo *)",
      "Bash(curl *)",
      "Bash(wget *)",
    ],
    ...fields,
  };
}

export const BUILTIN_WRITERS: ReadonlySet<string> = new Set([
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
]);

export const FILE_WRITERS: ReadonlySet<string> = new Set([
  ...BUILTIN_WRITERS,
  "vscode_edit",
  "vscode_write",
  "replace_string_in_file",
  "multi_replace_string_in_file",
  "create_file",
  "insert_edit_into_file",
  "edit_notebook_file",
  "apply_patch",
]);

const PATCHED_FILE_LINE = /^\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$/gm;
const PATH_ARGUMENTS: readonly string[] = ["file_path", "filePath", "notebook_path"];

function patchedPaths(patch: unknown): string[] {
  const text: string = patch === undefined ? "" : String(patch);
  return [...text.matchAll(PATCHED_FILE_LINE)].map((found) => found[1]);
}

function replacementPaths(replacements: unknown): unknown[] {
  if (!Array.isArray(replacements)) return [];
  return replacements.map((replacement: unknown) =>
    isRecord(replacement) ? replacement.filePath : undefined,
  );
}

export function writtenPaths(tool: string, input: Readonly<Record<string, unknown>>): string[] {
  if (!FILE_WRITERS.has(tool)) return [];
  if (tool === "apply_patch") return patchedPaths(input.input);
  const named: unknown[] = [
    ...PATH_ARGUMENTS.map((key) => input[key]),
    ...replacementPaths(input.replacements),
  ];
  return named.filter((path): path is string => typeof path === "string" && path !== "");
}

export const APPROVALS: readonly Approval[] = ["yolo", "exec", "always-ask"];

export function asApproval(value: unknown): Approval | null {
  return APPROVALS.find((a) => a === value) ?? null;
}

export type Tier = "read" | "write" | "exec" | "keep";

export const EXEC_TOOLS: ReadonlySet<string> = new Set([
  "Bash",
  "PowerShell",
  "KillShell",
  "KillBash",
  "Agent",
  "Task",
  "SendMessage",
  "Monitor",
]);

export const GIT_OWN_PATH: RegExp = /^\.git[. ]*(?::[^/]*)?(?:\/|$)/i;

export const CLAUDE_SETTINGS_PATH: RegExp =
  /^\.claude[. ]*\/(?:settings(?:\.local)?\.json|(?:skills|agents|commands)[. ]*\/.*\.md)[. ]*(?::.*)?$/i;

export function tierOf(tool: string): Tier {
  if (EXEC_TOOLS.has(tool) || isOwnerMcp(tool)) return "exec";
  return BUILTIN_WRITERS.has(tool) ? "write" : "read";
}

export function isOwnerMcp(tool: string): boolean {
  return tool.startsWith("mcp__") && !tool.startsWith("mcp__luxebots__");
}

export function needsApproval(mode: Approval, tool: string, tier = tierOf(tool)): boolean {
  return tier === "exec" ? mode !== "yolo" : tier === "write" && mode === "always-ask";
}

export interface SessionFork {
  readonly session: string;
  readonly messageId: string | null;
}

export interface RequestSession {
  readonly sessionId: string | null;
  readonly fork: { readonly messageId: string | null } | null;
  readonly cacheTtl: CacheTtl | null;
  readonly stateless: boolean;
}

export interface RequestLimits {
  readonly maxCalls: number;
  readonly maxBudgetUsd: number;
}

export interface RequestAccess {
  readonly tools: readonly string[];
  readonly functions: readonly HarnessTool[];
  readonly subagents: readonly Subagent[];
  readonly sandbox: SandboxPolicy;
  readonly readRoot: string | null;
  readonly trusted: boolean;
  readonly approval: Approval;
  readonly canUseTool:
    | ((
        tool: string,
        input: Record<string, unknown>,
        signal: AbortSignal,
        tier?: Tier,
      ) => Promise<string | null>)
    | null;
  readonly mcp: McpAccess | null;
}

export interface StopContext {
  readonly wroteFile: boolean;
  readonly said?: string;
}

export interface RequestHooks {
  readonly afterEdits: readonly string[];
  readonly beforeWrite: ((path: string) => string | null) | null;
  readonly beforeStop: ((context: StopContext) => Promise<string | null>) | null;
  readonly web: WebWatch | null;
  readonly watchShell: ShellWatch | null;
}

export interface RequestLive {
  readonly liveText: boolean;
  readonly steers: ((signal?: AbortSignal) => Promise<Steer>) | null;
  readonly onDelivered: ((id: string | typeof INSTRUCTION_READ) => void) | null;
  readonly onControl: ((control: RunControl | null) => void) | null;
}

interface RequestSubject {
  readonly systemPrompt: string;
  readonly instruction: string;
  readonly cwd: string;
  readonly model: string;
  readonly effort: Effort;
  readonly images: readonly Attachment[];
  readonly outputSchema: Record<string, unknown> | null;
  readonly claudeCode: boolean;
}

export interface BrainRequest extends RequestSubject {
  readonly session: RequestSession;
  readonly limits: RequestLimits;
  readonly access: RequestAccess;
  readonly hooks: RequestHooks;
  readonly live: RequestLive;
}

export type BrainRequestFields = RequestSubject &
  RequestSession &
  RequestLimits &
  RequestAccess &
  RequestHooks &
  RequestLive;

export interface McpAccess {
  readonly role: string;
  readonly readOnly: boolean;
}

export function writesOrRuns(tool: string): boolean {
  return FILE_WRITERS.has(tool) || tool === "Bash" || tool === "PowerShell";
}

export function canWriteOrRun(
  tools: readonly string[],
  functions: readonly HarnessTool[],
): boolean {
  return tools.some(writesOrRuns) || functions.some((f) => f.writes !== null || f.shell !== null);
}

export interface RunControl {
  stopTask(id: string): Promise<void>;
}

export interface ShellWatch {
  before(id: string, command: { readonly isBackground: boolean }): Promise<void>;
  after(id: string, command?: { readonly ended: boolean }): Promise<void>;
}

export interface WebWatch {
  before(tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<string | null>;
  after(tool: string, result: string): void;
}

function withoutUndefined<T extends object>(record: T): T {
  const defined = Object.entries(record).filter(([, value]) => value !== undefined);
  return Object.fromEntries(defined) as T;
}

const DEFAULT_MAX_CALLS = 30;
const DEFAULT_MAX_BUDGET_USD = 5;

type RequiredRequestFields = Pick<BrainRequest, "systemPrompt" | "instruction" | "cwd">;

function subjectOf(fields: BrainRequestFields): RequestSubject {
  const { systemPrompt, instruction, cwd, model, effort, images, outputSchema, claudeCode } =
    fields;
  return { systemPrompt, instruction, cwd, model, effort, images, outputSchema, claudeCode };
}

function accessOf(fields: BrainRequestFields): RequestAccess {
  const { tools, functions, subagents, sandbox, readRoot } = fields;
  const { trusted, approval, canUseTool, mcp } = fields;
  return {
    tools,
    functions,
    subagents,
    sandbox,
    readRoot,
    trusted,
    approval,
    canUseTool,
    mcp,
  };
}

function hooksOf(fields: BrainRequestFields): RequestHooks {
  const { afterEdits, beforeWrite, beforeStop, web, watchShell } = fields;
  return { afterEdits, beforeWrite, beforeStop, web, watchShell };
}

function defaultFields(): Omit<BrainRequestFields, keyof RequiredRequestFields> {
  return {
    model: DEFAULT_MODEL,
    effort: DEFAULT_EFFORT,
    images: [],
    outputSchema: null,
    claudeCode: true,
    sessionId: null,
    fork: null,
    cacheTtl: null,
    stateless: false,
    maxCalls: DEFAULT_MAX_CALLS,
    maxBudgetUsd: DEFAULT_MAX_BUDGET_USD,
    tools: [],
    functions: [],
    subagents: [],
    sandbox: newSandboxPolicy(),
    readRoot: null,
    trusted: true,
    approval: "yolo",
    canUseTool: null,
    mcp: null,
    afterEdits: [],
    beforeWrite: null,
    beforeStop: null,
    web: null,
    watchShell: null,
    liveText: false,
    steers: null,
    onDelivered: null,
    onControl: null,
  };
}

export function newBrainRequest(
  fields: RequiredRequestFields & Partial<BrainRequestFields>,
): BrainRequest {
  const { systemPrompt, instruction, cwd } = fields;
  const merged: BrainRequestFields = {
    ...defaultFields(),
    ...withoutUndefined(fields),
    systemPrompt,
    instruction,
    cwd,
  };
  const { sessionId, fork, cacheTtl, stateless, maxCalls, maxBudgetUsd } = merged;
  const { liveText, steers, onDelivered, onControl } = merged;
  return {
    ...subjectOf(merged),
    session: { sessionId, fork, cacheTtl, stateless },
    limits: { maxCalls, maxBudgetUsd },
    access: accessOf(merged),
    hooks: hooksOf(merged),
    live: { liveText, steers, onDelivered, onControl },
  };
}

export interface Subagent {
  readonly name: string;
  readonly description: string;
  readonly prompt: string;
  readonly tools: readonly string[];
  readonly model: string | null;
  readonly effort: Effort | null;
}

export function newSubagent(
  fields: Pick<Subagent, "name" | "description" | "prompt"> & Partial<Subagent>,
): Subagent {
  return { tools: ["Read", "Glob", "Grep"], model: null, effort: null, ...fields };
}

export type ToolQuestion = (
  input: Record<string, unknown>,
) => { refused: string } | { text: string; definition: MetricDefinition };

export interface HarnessTool {
  readonly name: string;
  readonly description: string;
  readonly schema: Record<string, unknown>;
  readonly handler: (input: Record<string, unknown>) => Promise<string>;
  readonly readOnly: boolean;
  readonly writes: ((input: Record<string, unknown>) => string | null) | null;
  readonly shell: ((input: Record<string, unknown>) => boolean) | null;
  readonly keeps: boolean;
}

export function newHarnessTool(
  fields: Pick<HarnessTool, "name" | "description" | "schema" | "handler"> & Partial<HarnessTool>,
): HarnessTool {
  return { readOnly: false, writes: null, shell: null, keeps: false, ...fields };
}

const FENCE_MARK_BYTES = 8;

export function fenceUntrusted(what: string, text: string): string {
  const mark = randomBytes(FENCE_MARK_BYTES).toString("hex");
  return `--- ${what} ${mark} ---\n${text}\n--- end ${mark} ---`;
}

export class Toolkit {
  readonly functions: readonly HarnessTool[];
  readonly replacements: Readonly<Record<string, readonly string[]>>;
  readonly lendsNoWriters: boolean;
  readonly note: string;
  readonly denied: readonly string[];
  readonly confined: boolean;

  constructor(
    functions: readonly HarnessTool[],
    swap: Readonly<Record<string, readonly string[]>>,
    options: {
      readonly readonly?: boolean;
      readonly note?: string;
      readonly denied?: readonly string[];
      readonly confined?: boolean;
    } = {},
  ) {
    this.functions = functions;
    this.replacements = swap;
    this.lendsNoWriters = options.readonly ?? false;
    this.note = options.note ?? "";
    this.denied = options.denied ?? [];
    this.confined = options.confined ?? false;
  }

  lentNames(tools: readonly string[]): readonly string[] {
    const swap = this.replacements;
    return [...new Set(tools.flatMap((t) => (Object.hasOwn(swap, t) ? swap[t] : [t])))];
  }
}

export type TraceEvent = {
  readonly text: string;
  readonly tool: string | null;
  readonly call: string | null;
  readonly parent: string | null;
} & (
  | {
      readonly kind: Exclude<TraceKind, "rate_limit">;
      readonly input: Record<string, unknown> | null;
    }
  | { readonly kind: "rate_limit"; readonly input: RateLimit }
);

type TraceFields = Partial<Pick<TraceEvent, "tool" | "call" | "parent">> & {
  readonly text: string;
} & (
    | {
        readonly kind: Exclude<TraceKind, "rate_limit">;
        readonly input?: Record<string, unknown> | null;
      }
    | { readonly kind: "rate_limit"; readonly input: RateLimit }
  );

export function newTraceEvent(fields: TraceFields): TraceEvent {
  return { tool: null, call: null, parent: null, input: null, ...fields };
}

export type TraceListener = (event: TraceEvent) => void;

export interface BrainResult {
  readonly sessionId: string;
  readonly text: string;
  readonly structured: unknown;
  readonly costUsd: number;
  readonly isError: boolean;
  readonly error: string | null;
  readonly usage: Partial<Usage>;
  readonly tail: string | null;
}

export interface Usage {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cacheWrite1h: number;
  readonly output: number;
  readonly context: number;
}

export interface RunCost {
  readonly costUsd: number;
  readonly tokens: number;
  readonly durationMs: number;
  readonly contextTokens: number;
  readonly outputTokens: number;
  readonly contextWindow?: number;
  readonly isError: boolean;
}

export function newBrainResult(
  fields: Pick<BrainResult, "sessionId" | "text"> & Partial<BrainResult>,
): BrainResult {
  return {
    structured: null,
    costUsd: 0.0,
    isError: false,
    error: null,
    usage: {},
    tail: null,
    ...fields,
  };
}

export const Verifier = { READ: "read", RUN: "run", HUMAN: "human" } as const;
export type Verifier = (typeof Verifier)[keyof typeof Verifier];

export function asVerifier(value: unknown): Verifier {
  return enumMember("Verify", Verifier, value);
}

export interface Criterion {
  readonly text: string;
  readonly verify: Verifier;
}

export type FeatureSpec = {
  readonly title: string;
  readonly userStories: readonly string[];
  readonly acceptanceCriteria: readonly Criterion[];
  readonly questions: readonly Question[];
};

export interface Changeset {
  readonly status: "changed" | "no_change";
  readonly summary: string;
  readonly files: readonly string[];
}

export function newChangeset(
  fields: Pick<Changeset, "status" | "summary"> & Partial<Changeset>,
): Changeset {
  return { files: [], ...fields };
}

export const BugKind = { SERVICE: "service", INTEGRATION: "integration" } as const;
export type BugKind = (typeof BugKind)[keyof typeof BugKind];

export function asBugKind(value: unknown): BugKind {
  return enumMember("BugKind", BugKind, value);
}

export interface Finding {
  readonly title: string;
  readonly body: string;
  readonly priority: number;
  readonly confidence: number;
  readonly location: string;
  readonly kind: BugKind;
  readonly owner: Role;
}

interface Verified {
  readonly criterion: number;
  readonly shot: string;
}

export interface ReviewReport {
  readonly findings: readonly Finding[];
  readonly unverified: readonly string[];
  readonly summary: string;
  readonly verified: readonly Verified[];
}

export const CODER_ROLES: ReadonlySet<Role> = new Set([
  Role.AI_ENGINEER,
  Role.SOFTWARE_ENGINEER,
  Role.UI_ENGINEER,
]);

function normalizedPath(path: string): string {
  const forward: string = path.replaceAll("\\", "/");
  const relative: string = forward.startsWith("./") ? forward.slice(2) : forward;
  return relative.replace(/\/+$/, "").toLowerCase();
}

export interface PlanTask {
  readonly id: string;
  readonly role: Role;
  readonly instruction: string;
  readonly dependsOn: readonly string[];
  readonly files: readonly string[];
  readonly model?: Alias;
}

export const DEFAULT_TASK_MODEL = "default";

function taskModel(value: unknown): Alias | undefined {
  if (value === undefined || value === null || value === "" || value === DEFAULT_TASK_MODEL) {
    return undefined;
  }
  const alias: Alias | undefined = asAlias(value);
  if (alias === undefined) {
    throw new InvalidValueError(
      `model must be one of ${[DEFAULT_TASK_MODEL, ...ALIASES].join(", ")}`,
    );
  }
  return alias;
}

export function newPlanTask(
  fields: Pick<PlanTask, "id" | "role" | "instruction"> & Partial<PlanTask>,
): PlanTask {
  return { dependsOn: [], files: [], ...fields };
}

function pathsOverlap(first: string, second: string): boolean {
  return (
    first === second ||
    first.endsWith(`/${second}`) ||
    second.endsWith(`/${first}`) ||
    first.startsWith(`${second}/`) ||
    second.startsWith(`${first}/`)
  );
}

export function filesDisjoint(task: PlanTask, other: PlanTask): boolean {
  if (task.files.length === 0 || other.files.length === 0) {
    return false;
  }
  const otherPaths: string[] = other.files.map(normalizedPath);
  return !task.files
    .map(normalizedPath)
    .some((path) => otherPaths.some((otherPath) => pathsOverlap(path, otherPath)));
}

function checkTask(task: PlanTask, ids: ReadonlySet<string>): void {
  if (!CODER_ROLES.has(task.role)) {
    throw new InvalidValueError(`${task.id}: role ${task.role} is not a coder role`);
  }
  const unknown: string[] = [...new Set(task.dependsOn)].filter((id) => !ids.has(id)).sort();
  if (unknown.length > 0) {
    const quoted: string = unknown.map((id) => JSON.stringify(id)).join(", ");
    throw new InvalidValueError(`${task.id}: unknown dependency [${quoted}]`);
  }
}

export class Plan {
  readonly tasks: readonly PlanTask[];

  constructor(tasks: readonly PlanTask[]) {
    this.tasks = tasks;
    const ids = new Set<string>(tasks.map((task) => task.id));
    if (ids.size !== tasks.length) {
      throw new InvalidValueError("duplicate task id");
    }
    for (const task of tasks) {
      checkTask(task, ids);
    }
    this.assertAcyclic();
  }

  ready(done: ReadonlySet<string>): readonly PlanTask[] {
    return this.tasks.filter(
      (task) => !done.has(task.id) && task.dependsOn.every((id) => done.has(id)),
    );
  }

  private assertAcyclic(): void {
    const done = new Set<string>();
    for (let batch = this.ready(done); batch.length > 0; batch = this.ready(done)) {
      for (const task of batch) {
        done.add(task.id);
      }
    }
    if (done.size !== this.tasks.length) {
      throw new InvalidValueError("dependency cycle");
    }
  }
}

type JsonObject = Record<string, unknown>;

function requiredField(record: JsonObject, key: string): unknown {
  if (!Object.hasOwn(record, key)) {
    throw new InvalidValueError(`missing ${key}`);
  }
  return record[key];
}

function requiredText(record: JsonObject, key: string): string {
  const value: unknown = requiredField(record, key);
  if (typeof value !== "string") {
    throw new InvalidValueError(`${key} must be a string`);
  }
  return value;
}

function optionalTexts(record: JsonObject, key: string): string[] {
  const value: unknown = record[key] ?? [];
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === "string")) {
    throw new InvalidValueError(`${key} must be a list of strings`);
  }
  return [...value];
}

function parsePlanTask(json: unknown): PlanTask {
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    throw new InvalidValueError("each task must be an object");
  }
  const record: JsonObject = { ...json };
  const model: Alias | undefined = taskModel(record.model);
  return {
    id: requiredText(record, "id"),
    role: asRole(requiredField(record, "role")),
    ...(model ? { model } : {}),
    instruction: requiredText(record, "instruction"),
    dependsOn: optionalTexts(record, "dependsOn"),
    files: optionalTexts(record, "files"),
  };
}

export function parsePlan(json: Record<string, unknown>): Plan {
  const tasks: unknown = requiredField(json, "tasks");
  if (!Array.isArray(tasks)) {
    throw new InvalidValueError("tasks must be a list");
  }
  if (tasks.length === 0) {
    throw new InvalidValueError("a plan needs at least one task");
  }
  return new Plan(tasks.map(parsePlanTask));
}

export function planToJson(plan: Plan): { tasks: PlanTask[] } {
  return {
    tasks: plan.tasks.map((task) => ({
      id: task.id,
      role: task.role,
      ...(task.model ? { model: task.model } : {}),
      instruction: task.instruction,
      dependsOn: [...task.dependsOn],
      files: [...task.files],
    })),
  };
}

function scalarText(value: unknown): string {
  if (typeof value === "boolean") {
    return value ? "yes" : "no";
  }
  return String(value);
}

const isContainer = (value: unknown): value is Record<string, unknown> | unknown[] =>
  typeof value === "object" && value !== null;

function describeItem(item: unknown, indent: number): string {
  return isContainer(item)
    ? describeForHumans(item, indent + 1).trimStart()
    : describeForHumans(item);
}

function describeEntry(key: string, value: unknown, indent: number): string {
  const pad: string = "  ".repeat(indent);
  const isFilled: boolean = isContainer(value) && Object.keys(value).length > 0;
  return isFilled
    ? `${pad}${key}:\n${describeForHumans(value, indent + 1)}`
    : `${pad}${key}: ${describeForHumans(value)}`;
}

export function describeForHumans(output: unknown, indent = 0): string {
  const pad: string = "  ".repeat(indent);
  if (Array.isArray(output)) {
    if (output.length === 0) {
      return `${pad}-`;
    }
    return output.map((item) => `${pad}- ${describeItem(item, indent)}`).join("\n");
  }
  if (isContainer(output)) {
    return Object.entries(output)
      .map(([key, value]) => describeEntry(key, value, indent))
      .join("\n");
  }
  return output === null || output === undefined ? "" : scalarText(output);
}
