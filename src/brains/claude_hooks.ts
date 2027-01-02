import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type {
  CanUseTool,
  HookCallback,
  HookCallbackMatcher,
  HookInput,
  HookJSONOutput,
  Options,
  PermissionResult,
  SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  BrainRequest,
  RequestAccess,
  RequestHooks,
  ShellWatch,
  WebWatch,
} from "../core/domain.ts";
import {
  BUILTIN_WRITERS,
  CLAUDE_SETTINGS_PATH,
  EXEC_TOOLS,
  FILE_WRITERS,
  GIT_OWN_PATH,
  isOwnerMcp,
  writtenPaths,
} from "../core/domain.ts";
import { homeDir } from "../core/home.ts";
import { gitGuard } from "../repo/git_guard.ts";
import { errorText } from "../std/errors.ts";
import { isDir, relativeTo, resolveReal } from "../std/files.ts";
import type { Json } from "../std/values.ts";
import {
  MCP_PREFIX,
  objectOf,
  SHELL_TOOL,
  STRUCTURED_OUTPUT_TOOL,
  unprefixed,
} from "./claude_values.ts";

type HookOptions = Parameters<HookCallback>[2];
type PermissionContext = Parameters<CanUseTool>[2];

const SPAWN_TOOLS: readonly string[] = ["Agent", "Task"];
const BUILTIN_WRITER_MATCHER: string = [...BUILTIN_WRITERS].join("|");
const BUILTIN_READER_MATCHER: string = "Read|Grep|Glob";
const WEB_MATCHER: string = "WebSearch|WebFetch";
const COMMAND_MATCHER: string = "Bash|PowerShell|Monitor";
const COMMAND_TOOLS: ReadonlySet<string> = new Set(COMMAND_MATCHER.split("|"));
const SPAWN_MATCHER: string = SPAWN_TOOLS.join("|");
const EXEC_MATCHER: string = [...EXEC_TOOLS].join("|");
const EXEC_BESIDE_SHELL_MATCHER: string = [...EXEC_TOOLS]
  .filter((tool) => tool !== SHELL_TOOL)
  .join("|");
const CREW_TOOL_MATCHER: string = [
  ...[...FILE_WRITERS].flatMap((tool) => [tool, `${MCP_PREFIX}${tool}`]),
  ...SPAWN_TOOLS,
].join("|");

const SECONDS_PER_DAY: number = 24 * 60 * 60;
const HUMAN_HOOK_TIMEOUT_S: number = SECONDS_PER_DAY;
const ANSWER_GRACE_S: number = 60;
const STOP_HOOK_TIMEOUT_S: number = 60 * 60;
const MS_PER_S: number = 1000;
const NO_ANSWER_REFUSAL: string = "nobody answered in time: it does not run.";

function wrapUpNotice(modelCalls: number): string {
  return (
    `You have used your budget of ${modelCalls} model calls. Wrap up now: start nothing new, finish` +
    " the step you are on and give your final answer, saying what is left undone."
  );
}

export class Budget {
  private readonly callIds: Set<string> = new Set();
  private readonly softLimit: number;
  private isTold: boolean = false;

  constructor(softLimit: number) {
    this.softLimit = softLimit;
  }

  count(message: SDKMessage): void {
    if (message.type === "assistant" && (message.parent_tool_use_id ?? null) === null) {
      this.callIds.add(message.message.id || message.uuid || "");
    }
  }

  readonly hook: HookCallback = async (input: HookInput): Promise<HookJSONOutput> => {
    if (
      input.hook_event_name !== "PostToolUse" ||
      this.isTold ||
      this.callIds.size < this.softLimit ||
      input.agent_id !== undefined ||
      input.tool_name === STRUCTURED_OUTPUT_TOOL
    ) {
      return {};
    }
    this.isTold = true;
    const additionalContext = wrapUpNotice(this.softLimit);
    return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext } };
  };
}

function crewReminder(missingNames: string): string {
  return (
    `You changed files but did not spawn ${missingNames}. Spawn them now, all in one message so they` +
    " work at the same time, act on what they report, then give your final answer."
  );
}

function isEnvironmentSetup(file: string): boolean {
  return file.split(/[\\/]/).includes(".venv");
}

function changesTheWork(written: readonly string[]): boolean {
  return written.length === 0 || !written.every(isEnvironmentSetup);
}

export class Crew {
  private readonly names: readonly string[];
  private readonly spawned: Set<string> = new Set();
  private hasChanged: boolean = false;
  private isReminded: boolean = false;

  constructor(names: readonly string[]) {
    this.names = names;
  }

  get edited(): boolean {
    return this.hasChanged;
  }

  readonly toolHook: HookCallback = async (input: HookInput): Promise<HookJSONOutput> => {
    if (input.hook_event_name === "PostToolUse" && input.agent_id === undefined) {
      this.record(unprefixed(input.tool_name), objectOf(input.tool_input));
    }
    return {};
  };

  private record(toolName: string, toolInput: Json): void {
    if (FILE_WRITERS.has(toolName) && changesTheWork(writtenPaths(toolName, toolInput))) {
      this.hasChanged = true;
    } else if (SPAWN_TOOLS.includes(toolName) && this.hasChanged) {
      const subagent = toolInput.subagent_type;
      if (typeof subagent === "string") this.spawned.add(subagent);
    }
  }

  readonly stopReminder = async (): Promise<HookJSONOutput> => {
    const missing = this.names.filter((name) => !this.spawned.has(name));
    if (!this.hasChanged || missing.length === 0 || this.isReminded) return {};
    this.isReminded = true;
    return { decision: "block", reason: crewReminder(missing.join(", ")) };
  };
}

function deny(reason: string): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  };
}

function denialOrNothing(reason: string | null): HookJSONOutput {
  return reason === null ? {} : deny(reason);
}

function firstAnswer(...hooks: HookCallback[]): HookCallback {
  return async (
    input: HookInput,
    toolUseId: string | undefined,
    options: HookOptions,
  ): Promise<HookJSONOutput> => {
    for (const hook of hooks) {
      const answer = await hook(input, toolUseId, options);
      if (Object.keys(answer).length > 0) return answer;
    }
    return {};
  };
}

function denyOnThrow(guard: HookCallback): HookCallback {
  return async (
    input: HookInput,
    toolUseId: string | undefined,
    options: HookOptions,
  ): Promise<HookJSONOutput> => {
    try {
      return await guard(input, toolUseId, options);
    } catch (error) {
      return deny(`luxebots could not check this call (${errorText(error)}): it does not run.`);
    }
  };
}

async function answeredInTime(
  ask: (signal: AbortSignal) => Promise<string | null>,
  signal: AbortSignal,
): Promise<string | null> {
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), (HUMAN_HOOK_TIMEOUT_S - ANSWER_GRACE_S) * MS_PER_S);
  const gaveUp = Promise.withResolvers<string>();
  late.signal.addEventListener("abort", () => gaveUp.resolve(NO_ANSWER_REFUSAL), { once: true });
  try {
    return await Promise.race([ask(AbortSignal.any([signal, late.signal])), gaveUp.promise]);
  } finally {
    clearTimeout(timer);
  }
}

function beforeWriteHook(beforeWrite: (path: string) => string | null): HookCallback {
  return async (input: HookInput): Promise<HookJSONOutput> => {
    if (input.hook_event_name !== "PreToolUse") return {};
    if (!BUILTIN_WRITERS.has(input.tool_name)) return {};
    const [file] = writtenPaths(input.tool_name, objectOf(input.tool_input));
    return file === undefined ? {} : denialOrNothing(beforeWrite(file));
  };
}

const CLIMBING_SEGMENT: RegExp = /(^|[\\/{,])\.\.($|[\\/},])/;

function globBaseOf(pattern: string): string {
  const parts = pattern.split(/[\\/]/);
  const firstWild = parts.findIndex((part) => /[*?[\]{}]/.test(part));
  return parts.slice(0, firstWild < 0 ? -1 : firstWild).join("/");
}

function isWithin(folder: string | null, target: string): boolean {
  return folder !== null && relativeTo(folder, target) !== null;
}

function stringAt(toolInput: Json, key: string): string {
  const value = toolInput[key];
  return typeof value === "string" ? value : "";
}

interface FenceBounds {
  readonly cwd: string;
  readonly readRoot: string | null;
  readonly notes: string | null;
}

function runsProgram(toolName: string): boolean {
  return COMMAND_TOOLS.has(toolName) || isOwnerMcp(toolName);
}

class Fence {
  private readonly cwd: string;
  private readonly repo: string;
  private readonly root: string | null;
  private readonly state: string;
  private readonly notes: string | null;
  private readonly isRepoInState: boolean;

  constructor({ cwd, readRoot, notes }: FenceBounds) {
    this.cwd = path.resolve(cwd);
    this.repo = resolveReal(cwd);
    this.root = readRoot === null ? null : resolveReal(readRoot);
    this.state = resolveReal(homeDir());
    this.notes = notes === null ? null : resolveReal(notes);
    this.isRepoInState = isWithin(this.state, this.repo);
  }

  private resolvedOf(toolPath: string, base: string): string {
    const isHomeRelative = /^~([\\/]|$)/.test(toolPath);
    return resolveReal(
      isHomeRelative ? path.join(homedir(), toolPath.slice(1)) : path.resolve(base, toolPath),
    );
  }

  private isClosedState(real: string): boolean {
    return isWithin(this.state, real) && !(this.isRepoInState && isWithin(this.repo, real));
  }

  private stateRefusal(toolPath: string): string {
    return `${toolPath} is luxebots's own state (tokens, logins, other chats): no agent's file tool opens it.`;
  }

  private isInRepoAt(toolPath: string, pattern: RegExp): boolean {
    const named = relativeTo(this.cwd, path.resolve(this.cwd, toolPath));
    const real = relativeTo(this.repo, this.resolvedOf(toolPath, this.repo));
    return [named, real].some((relative) => relative !== null && pattern.test(relative));
  }

  isClaudeSettings(toolPath: string): boolean {
    return this.isInRepoAt(toolPath, CLAUDE_SETTINGS_PATH);
  }

  private writeRefusal(toolPath: string): string | null {
    const real = this.resolvedOf(toolPath, this.repo);
    if (isWithin(this.notes, real)) return null;
    if (this.isClosedState(real)) return this.stateRefusal(toolPath);
    if (this.isInRepoAt(toolPath, GIT_OWN_PATH)) {
      return `${toolPath} is git's own: no agent's file tool writes there.`;
    }
    if (isWithin(this.repo, real)) return null;
    return `${toolPath} is outside the repo: a file tool writes only inside it. Say what should change there, for its human to do.`;
  }

  private readRefusal(toolPath: string, base: string = this.repo): string | null {
    const real = this.resolvedOf(toolPath, base);
    if (isWithin(this.notes, real)) return null;
    if (this.isClosedState(real)) return this.stateRefusal(toolPath);
    if (this.root === null || isWithin(this.root, real)) return null;
    return `${toolPath} is outside the repo: in this chat only the repo's own files are read.`;
  }

  private globRefusal(pattern: string, folder: string): string | null {
    if (this.root !== null && CLIMBING_SEGMENT.test(pattern)) {
      return `${pattern} is outside the repo: in this chat only the repo's own files are read.`;
    }
    return this.readRefusal(globBaseOf(pattern), path.resolve(this.repo, folder));
  }

  private refusalFor(toolName: string, toolInput: Json): string | null {
    if (BUILTIN_WRITERS.has(toolName)) {
      const [file] = writtenPaths(toolName, toolInput);
      return file === undefined ? null : this.writeRefusal(file);
    }
    if (toolName === "Read") {
      const file = stringAt(toolInput, "file_path");
      return file === "" ? null : this.readRefusal(file);
    }
    if (toolName !== "Grep" && toolName !== "Glob") return null;
    const folder = stringAt(toolInput, "path") || ".";
    const refused = this.readRefusal(folder);
    if (refused !== null || toolName === "Grep") return refused;
    return this.globRefusal(stringAt(toolInput, "pattern"), folder);
  }

  private holdsState(toolInput: Json): boolean {
    const folder = this.resolvedOf(stringAt(toolInput, "path") || ".", this.repo);
    return folder !== this.state && isWithin(folder, this.state);
  }

  private narrowedGrep(toolInput: Json): HookJSONOutput {
    if (!this.holdsState(toolInput)) return {};
    const stateName = path.basename(this.state).replace(/[\s,{}[\]*?!\\]/g, "?");
    const glob = `${stringAt(toolInput, "glob")} !**/${stateName}/**`.trim();
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: { ...toolInput, glob },
      },
    };
  }

  readonly hook: HookCallback = async (input: HookInput): Promise<HookJSONOutput> => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const toolInput = objectOf(input.tool_input);
    const refused = this.refusalFor(input.tool_name, toolInput);
    if (refused !== null) return deny(refused);
    return input.tool_name === "Grep" ? this.narrowedGrep(toolInput) : {};
  };

  readonly globResultHook: HookCallback = async (input: HookInput): Promise<HookJSONOutput> => {
    if (input.hook_event_name !== "PostToolUse") return {};
    if (!this.holdsState(objectOf(input.tool_input))) return {};
    const response = objectOf(input.tool_response);
    const found = Array.isArray(response.filenames) ? response.filenames : [];
    const filenames = found.filter(
      (name) => typeof name === "string" && !this.isClosedState(this.resolvedOf(name, this.repo)),
    );
    const updatedToolOutput = {
      ...response,
      filenames,
      numFiles: filenames.length,
      totalMatches: filenames.length,
    };
    return { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput } };
  };
}

function besideTheNotes(cwd: string, state: string, notes: string): string[] {
  const rules: string[] = [];
  let folder = state;
  for (const kept of (relativeTo(state, notes) ?? "").split("/")) {
    for (const name of readdirSync(folder)) {
      if (name === kept) continue;
      const sibling = relativeTo(cwd, path.join(folder, name)) ?? name;
      rules.push(`Read(${sibling})`, `Read(${sibling}/**)`);
    }
    folder = path.join(folder, kept);
    if (!isDir(folder)) break;
  }
  return rules;
}

export function sealedStateRules(cwd: string, notes: string | null = null): string[] {
  const repo = resolveReal(cwd);
  const state = resolveReal(homeDir());
  const relative = relativeTo(repo, state);
  if (relative === null || relative === ".") return [];
  const kept = notes === null ? null : resolveReal(notes);
  return kept !== null && isWithin(state, kept)
    ? besideTheNotes(repo, state, kept)
    : [`Read(${relative}/**)`];
}

function approvalHook(ask: NonNullable<RequestAccess["canUseTool"]>): HookCallback {
  return async (
    input: HookInput,
    _toolUseId: string | undefined,
    { signal }: HookOptions,
  ): Promise<HookJSONOutput> => {
    if (input.hook_event_name !== "PreToolUse") return {};
    if (input.agent_id !== undefined && !runsProgram(input.tool_name)) return {};
    const toolInput = objectOf(input.tool_input);
    const reason = await answeredInTime(
      (waitSignal) => ask(input.tool_name, toolInput, waitSignal),
      signal,
    );
    return denialOrNothing(reason);
  };
}

function permit(decision: "allow" | "ask"): HookJSONOutput {
  return {
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision },
  };
}

const sendToGate: HookCallback = async (): Promise<HookJSONOutput> => permit("ask");

function writeGate(request: BrainRequest, fence: Fence): HookCallback | null {
  const { canUseTool: ask, approval } = request.access;
  if (ask === null) return null;
  return async (
    input: HookInput,
    _toolUseId: string | undefined,
    { signal }: HookOptions,
  ): Promise<HookJSONOutput> => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const toolInput = objectOf(input.tool_input);
    const [file] = writtenPaths(input.tool_name, toolInput);
    if (file === undefined || !fence.isClaudeSettings(file)) {
      return approval === "always-ask" ? permit("ask") : {};
    }
    const reason = await answeredInTime(
      (waitSignal) => ask(input.tool_name, toolInput, waitSignal, "exec"),
      signal,
    );
    return reason === null ? permit("allow") : deny(reason);
  };
}

function spawnGuard(request: BrainRequest): HookCallback {
  const listed: ReadonlySet<string> = new Set(request.access.subagents.map(({ name }) => name));
  return async (input: HookInput): Promise<HookJSONOutput> => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const type = stringAt(objectOf(input.tool_input), "subagent_type");
    return listed.has(type)
      ? {}
      : deny(
          `no subagent "${type}" here: this run has a shell, so only its own subagents are spawned (${[...listed].join(", ") || "none"}).`,
        );
  };
}

function urlHostOf(url: string): string | null {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname;
  } catch {
    return null;
  }
}

function dottedQuadOf(mappedHigh: string, mappedLow: string): string {
  const high = Number.parseInt(mappedHigh, 16);
  const low = Number.parseInt(mappedLow, 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

function isLocalIpv6(address: string): boolean {
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(address);
  if (mapped !== null) return isLocalIpv4(dottedQuadOf(mapped[1] ?? "", mapped[2] ?? "")) === true;
  return (
    address === "::" || address === "::1" || /^f[cd]/.test(address) || /^fe[89ab]/.test(address)
  );
}

const LOCAL_IPV4_RANGES: readonly RegExp[] = [
  /^(0|10|127)\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

function isLocalIpv4(host: string): boolean | null {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return null;
  return LOCAL_IPV4_RANGES.some((range) => range.test(host));
}

function isLocalName(host: string): boolean {
  return !host.includes(".") || /(^|\.)localhost$/.test(host) || /\.(local|internal)$/.test(host);
}

export function localHostOf(url: string): string | null {
  const host = urlHostOf(url)?.toLowerCase().replace(/\.$/, "") ?? "";
  if (host === "") return "";
  if (host.startsWith("[")) return isLocalIpv6(host.slice(1, -1)) ? host : null;
  return (isLocalIpv4(host) ?? isLocalName(host)) ? host : null;
}

function localPageRefusal(toolInput: Json): string | null {
  const host = localHostOf(stringAt(toolInput, "url"));
  return host === null
    ? null
    : `${host || "that"} is this machine or its own network: no page is opened there.`;
}

function webBeforeHook(watch: WebWatch | null): HookCallback {
  return async (
    input: HookInput,
    _toolUseId: string | undefined,
    { signal }: HookOptions,
  ): Promise<HookJSONOutput> => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const toolInput = objectOf(input.tool_input);
    const local = input.tool_name === "WebFetch" ? localPageRefusal(toolInput) : null;
    if (local !== null) return deny(local);
    if (watch === null) return {};
    const reason = await answeredInTime(
      (waitSignal) => watch.before(input.tool_name, toolInput, waitSignal),
      signal,
    );
    return denialOrNothing(reason);
  };
}

function allStringsOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || typeof value !== "object") return "";
  return Object.values(value).map(allStringsOf).filter(Boolean).join("\n");
}

function webAfterHook(watch: WebWatch): HookCallback {
  return async (input: HookInput): Promise<HookJSONOutput> => {
    if (input.hook_event_name === "PostToolUse") {
      watch.after(input.tool_name, allStringsOf(input.tool_response));
    }
    return {};
  };
}

const gitHook: HookCallback = async (input: HookInput): Promise<HookJSONOutput> => {
  if (input.hook_event_name !== "PreToolUse") return {};
  const { command } = objectOf(input.tool_input);
  if (typeof command !== "string") return {};
  return denialOrNothing(
    gitGuard(command, input.tool_name === "PowerShell" ? "powershell" : "bash"),
  );
};

interface ShellHooks {
  readonly start: HookCallback;
  readonly done: HookCallback;
}

function shellHooks(watch: ShellWatch): ShellHooks {
  return {
    start: async (input: HookInput): Promise<HookJSONOutput> => {
      if (input.hook_event_name === "PreToolUse") {
        const isBackground = objectOf(input.tool_input).run_in_background === true;
        await watch.before(input.tool_use_id, { isBackground });
      }
      return {};
    },
    done: async (input: HookInput): Promise<HookJSONOutput> => {
      if (input.hook_event_name === "PostToolUse") await watch.after(input.tool_use_id);
      else if (
        input.hook_event_name === "PostToolUseFailure" ||
        input.hook_event_name === "PermissionDenied"
      ) {
        await watch.after(input.tool_use_id, { ended: true });
      }
      return {};
    },
  };
}

export interface PermissionGate {
  readonly ask: NonNullable<RequestAccess["canUseTool"]>;
  readonly watch: ShellWatch | null;
  readonly lentWriters: ReadonlySet<string>;
}

export function permissionHandler({ ask, watch, lentWriters }: PermissionGate): CanUseTool {
  return async (
    tool: string,
    input: Record<string, unknown>,
    { signal, agentID, toolUseID }: PermissionContext,
  ): Promise<PermissionResult> => {
    const isLent = tool.startsWith(MCP_PREFIX);
    const isAsked = agentID === undefined || runsProgram(tool);
    let reason: string | null = null;
    if (isAsked && lentWriters.has(tool)) {
      reason = await ask(tool.slice(MCP_PREFIX.length), input, signal, "write");
    } else if (isAsked && !isLent) {
      reason = await ask(tool, input, signal);
    }
    if (reason !== null && tool === SHELL_TOOL) await watch?.after(toolUseID, { ended: true });
    return reason === null
      ? { behavior: "allow", updatedInput: input }
      : { behavior: "deny", message: reason };
  };
}

function stopHook(crew: Crew, beforeStop: RequestHooks["beforeStop"]): HookCallback {
  return async (input: HookInput): Promise<HookJSONOutput> => {
    const reminder = await crew.stopReminder();
    if ("decision" in reminder) return reminder;
    if (!beforeStop) return {};
    const answer = input.hook_event_name === "Stop" ? input.last_assistant_message : undefined;
    const reason = await beforeStop({ wroteFile: crew.edited, said: answer });
    return reason ? { decision: "block", reason } : {};
  };
}

type Hooks = NonNullable<Options["hooks"]>;

export interface RunCounters {
  readonly budget: Budget;
  readonly crew: Crew;
}

export interface HookContext extends RunCounters {
  readonly notes: string | null;
  readonly servers: readonly string[];
}

function humanMatcher(matcher: string, hook: HookCallback): HookCallbackMatcher {
  return { matcher, hooks: [hook], timeout: HUMAN_HOOK_TIMEOUT_S };
}

function yoloApprovalHook(request: BrainRequest): HookCallback | null {
  return request.access.approval === "yolo" && request.access.canUseTool !== null
    ? denyOnThrow(approvalHook(request.access.canUseTool))
    : null;
}

function fileMatchers(request: BrainRequest, fence: Fence): HookCallbackMatcher[] {
  const fenced = denyOnThrow(fence.hook);
  const { beforeWrite } = request.hooks;
  const gate = writeGate(request, fence);
  const writers = [
    fenced,
    beforeWrite === null ? null : beforeWriteHook(beforeWrite),
    gate === null ? null : denyOnThrow(gate),
  ].filter((hook) => hook !== null);
  const writer = firstAnswer(...writers);
  return [
    { matcher: BUILTIN_READER_MATCHER, hooks: [fenced] },
    gate === null
      ? { matcher: BUILTIN_WRITER_MATCHER, hooks: [writer] }
      : humanMatcher(BUILTIN_WRITER_MATCHER, writer),
    { matcher: COMMAND_MATCHER, hooks: [denyOnThrow(gitHook)] },
  ];
}

function approvalMatchers(
  request: BrainRequest,
  hook: HookCallback,
  servers: readonly string[],
  execMatcher: string,
): HookCallbackMatcher[] {
  const owners = servers.length > 0 ? [humanMatcher(`^mcp__(${servers.join("|")})__`, hook)] : [];
  return request.access.canUseTool === null ? [] : [humanMatcher(execMatcher, hook), ...owners];
}

function preToolUseMatchers(
  request: BrainRequest,
  { servers }: HookContext,
  fence: Fence,
  shellStart: HookCallback | null,
): HookCallbackMatcher[] {
  const approval = yoloApprovalHook(request);
  const matchers = fileMatchers(request, fence);
  const shell = [approval, shellStart].filter((hook) => hook !== null);
  if (shell.length > 0) matchers.push(humanMatcher(SHELL_TOOL, firstAnswer(...shell)));
  if (approval !== null) {
    matchers.push(...approvalMatchers(request, approval, servers, EXEC_BESIDE_SHELL_MATCHER));
  } else if (request.access.approval !== "yolo") {
    matchers.push(...approvalMatchers(request, sendToGate, servers, EXEC_MATCHER));
  }
  if (request.access.tools.some((tool) => COMMAND_TOOLS.has(tool))) {
    matchers.push({ matcher: SPAWN_MATCHER, hooks: [denyOnThrow(spawnGuard(request))] });
  }
  matchers.push(humanMatcher(WEB_MATCHER, denyOnThrow(webBeforeHook(request.hooks.web))));
  return matchers;
}

function postToolUseMatchers(
  request: BrainRequest,
  { budget, crew }: RunCounters,
): HookCallbackMatcher[] {
  const matchers: HookCallbackMatcher[] = [{ hooks: [budget.hook] }];
  if (request.hooks.afterEdits.length > 0 || request.hooks.beforeStop !== null) {
    matchers.push({ matcher: CREW_TOOL_MATCHER, hooks: [crew.toolHook] });
  }
  return matchers;
}

export function claudeHooks(request: BrainRequest, context: HookContext): Hooks {
  const shell = request.hooks.watchShell === null ? null : shellHooks(request.hooks.watchShell);
  const postToolUse = postToolUseMatchers(request, context);
  const fence = new Fence({
    cwd: request.cwd,
    readRoot: request.access.readRoot,
    notes: context.notes,
  });
  const hooks: Hooks = {
    PostToolUse: postToolUse,
    Stop: [
      { hooks: [stopHook(context.crew, request.hooks.beforeStop)], timeout: STOP_HOOK_TIMEOUT_S },
    ],
    PreToolUse: preToolUseMatchers(request, context, fence, shell?.start ?? null),
  };
  if (request.access.tools.includes("Glob")) {
    postToolUse.push({ matcher: "Glob", hooks: [fence.globResultHook] });
  }
  if (shell !== null) {
    const done = { matcher: SHELL_TOOL, hooks: [shell.done] };
    postToolUse.push(done);
    hooks.PostToolUseFailure = [done];
    hooks.PermissionDenied = [done];
  }
  if (request.hooks.web !== null) {
    postToolUse.push({ matcher: WEB_MATCHER, hooks: [webAfterHook(request.hooks.web)] });
  }
  return hooks;
}

export function lentWriterNames(
  request: BrainRequest,
  ask: RequestAccess["canUseTool"],
): Set<string> {
  return new Set(
    ask !== null && request.access.approval === "always-ask"
      ? request.access.functions
          .filter((tool) => tool.writes !== null)
          .map((tool) => `${MCP_PREFIX}${tool.name}`)
      : [],
  );
}
