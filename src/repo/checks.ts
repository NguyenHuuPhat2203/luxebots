import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CHECKS_FILE,
  type CheckResult,
  Flow,
  fnmatch,
  GATES,
  HoldRules,
  STEPS,
} from "../core/flow.ts";
import type { JobMsg, JobView } from "../core/wire.ts";
import { isAbort, sleep } from "../std/aio.ts";
import { unixNow } from "../std/dates.ts";
import { errorText, InvalidValueError } from "../std/errors.ts";
import { isFile, which } from "../std/files.ts";
import { launch, type OutputFile, outputFile, runToEnd, stopProcessTree } from "../std/proc.ts";
import { splitLines } from "../std/text.ts";
import { parseToml } from "../std/toml.ts";
import { isRecord, type Json } from "../std/values.ts";
import { readOnceSettled, type Stamped, setBounded } from "./cache.ts";
import { fingerprint, isSafeRef, isSafeRemote, workingTreeId } from "./repo.ts";
import { type OutputReader, reader } from "./widgets.ts";

const PASS_REUSED_FOR_S = 3600;
const MAX_PASSED_CHECKS = 256;
const FAILED_OUTPUT_CHARS = 2000;
const PASSED_OUTPUT_CHARS = 300;
const DEFAULT_CHECK_TIMEOUT_S = 300;
const DEFAULT_STAGING_TIMEOUT_S = 60;
const DEFAULT_SETUP_TIMEOUT_S = 300;
const JOB_REPORT_PERIOD_S = 1;
const ANSWER_TIMEOUT_MS = 1000;
const ANSWER_POLL_MS = 300;
const DEFAULT_REMOTE = "origin";
const MAX_BASELINES = 64;
const MAX_BASELINE_FINDINGS = 20_000;
const LINE_POSITION = /:\d+(?::\d+)?(?=[:\s]|$)|\(\d+,\d+\)/g;
const INDENTED_POSITION = /^(\s+)\d+:\d+(?=\s)/;
const NOTHING_TO_COMPARE =
  "no earlier run on these same files to compare with: some of this may be older than the change";

interface PassedCheck {
  readonly fingerprint: string;
  readonly passedAtS: number;
  readonly output: string;
}

const passedChecks = new Map<string, PassedCheck>();

export interface Finding {
  readonly key: string;
  readonly line: string;
}

const baselines = new Map<string, readonly Finding[]>();

export interface Staging {
  readonly argv: string[];
  readonly url: string;
  readonly env: Record<string, string>;
  readonly timeoutS: number;
}

export interface GitDecl {
  readonly base: string | null;
  readonly remote: string;
  readonly draft: boolean;
  readonly labels: readonly string[];
  readonly setup: readonly string[] | null;
  readonly setupTimeoutS: number;
}

export interface CheckCommand {
  readonly argv: string[];
  readonly timeoutS: number;
  readonly newOnly: boolean;
}

export interface Checks {
  readonly commands: Map<string, CheckCommand>;
  readonly autoApproveChange: boolean;
  readonly staging: Staging | null;
  readonly flows: Map<string, Flow>;
  readonly holdRules: HoldRules;
  readonly git: GitDecl | null;
}

export function newChecks(init: Partial<Checks> = {}): Checks {
  return {
    commands: new Map(),
    autoApproveChange: false,
    staging: null,
    flows: new Map(),
    holdRules: new HoldRules(),
    git: null,
    ...init,
  };
}

export class StagingError extends Error {
  override readonly name: string = "StagingError";
}

interface Scanned {
  readonly text: string;
  readonly end: number;
}

function singleQuoted(line: string, open: number): Scanned {
  const end = line.indexOf("'", open + 1);
  if (end < 0) throw new InvalidValueError("No closing quotation");
  return { text: line.slice(open + 1, end), end };
}

function doubleQuoted(line: string, open: number): Scanned {
  let text = "";
  for (let position = open + 1; position < line.length; position++) {
    if (line[position] === '"') return { text, end: position };
    const next = line[position + 1];
    if (line[position] === "\\" && next !== undefined && '"\\'.includes(next)) position++;
    text += line[position];
  }
  throw new InvalidValueError("No closing quotation");
}

function escaped(line: string, position: number): Scanned {
  if (position + 1 >= line.length) throw new InvalidValueError("No escaped character");
  return { text: line[position + 1], end: position + 1 };
}

function wordPart(line: string, position: number): Scanned {
  if (line[position] === "'") return singleQuoted(line, position);
  if (line[position] === '"') return doubleQuoted(line, position);
  if (line[position] === "\\") return escaped(line, position);
  return { text: line[position], end: position };
}

export function shlexSplit(line: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  for (let position = 0; position < line.length; position++) {
    if (/\s/.test(line[position])) {
      if (word !== null) words.push(word);
      word = null;
      continue;
    }
    const part = wordPart(line, position);
    word = (word ?? "") + part.text;
    position = part.end;
  }
  if (word !== null) words.push(word);
  return words;
}

function argvOf(runValue: unknown): string[] {
  let argv: string[];
  if (Array.isArray(runValue)) argv = runValue.map(String);
  else if (typeof runValue === "string") argv = shlexSplit(runValue);
  else
    throw new InvalidValueError(`run: a command string or a list, not ${JSON.stringify(runValue)}`);
  if (argv.length === 0) throw new InvalidValueError("empty command");
  return argv;
}

function tomlTable(value: unknown, what: string): Json {
  if (!isRecord(value)) throw new InvalidValueError(`${what} is not a table`);
  return value;
}

function tomlList(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new InvalidValueError(`${what} is not a list`);
  return value;
}

function assertAllKnown(picked: readonly unknown[], known: readonly unknown[], what: string): void {
  const unknownValue = picked.find((value) => !known.includes(value));
  if (unknownValue === undefined) return;
  const shown =
    typeof unknownValue === "string" ? JSON.stringify(unknownValue) : String(unknownValue);
  throw new InvalidValueError(`${what} ${shown} (one of ${known.join(", ")})`);
}

function declaredFlow(name: string, table: Json): Flow {
  const steps = tomlList(table.steps ?? [...STEPS], `flow ${name}: steps`);
  const gates = tomlList(table.gates ?? [...GATES], `flow ${name}: gates`);
  assertAllKnown(steps, STEPS, `flow ${name}: unknown step`);
  assertAllKnown(gates, GATES, `flow ${name}: unknown gate`);
  if (!(steps.includes("plan") && steps.includes("code"))) {
    throw new InvalidValueError(`flow ${name}: steps must keep plan and code`);
  }
  if (!gates.includes("done")) {
    throw new InvalidValueError(
      `flow ${name}: gates must keep done, a human signs before a deploy`,
    );
  }
  return new Flow(
    STEPS.filter((step) => steps.includes(step)),
    GATES.filter((gate) => gates.includes(gate)),
    String(table.about ?? ""),
  );
}

interface SecondsKey {
  readonly key: string;
  readonly what: string;
  readonly fallback: number;
}

function secondsOf(table: Json, { key, what, fallback }: SecondsKey): number {
  const value = table[key] ?? fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new InvalidValueError(
      `${what}.${key}: a number of seconds, not ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function isNonEmptyTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && item !== "");
}

function assertPatternCompiles(pattern: string): void {
  try {
    fnmatch("", pattern);
  } catch (error) {
    throw new InvalidValueError(
      `change_gate.paths: bad pattern ${JSON.stringify(pattern)}: ${errorText(error)}`,
    );
  }
}

function holdRulesOf(table: Json): HoldRules {
  const paths = table.paths ?? [];
  const maxFiles = table.max_files ?? null;
  if (!isNonEmptyTextList(paths)) {
    throw new InvalidValueError("change_gate.paths: a list of path patterns");
  }
  for (const pattern of paths) assertPatternCompiles(pattern);
  const isFileCount =
    typeof maxFiles === "number" && Number.isInteger(maxFiles) && (maxFiles as number) >= 1;
  if (maxFiles !== null && !isFileCount) {
    throw new InvalidValueError("change_gate.max_files: a whole number of files, 1 or more");
  }
  return new HoldRules(paths, maxFiles as number | null);
}

interface NameKey {
  readonly key: "base" | "remote";
  readonly isSafe: (name: string) => boolean;
  readonly problem: string;
}

function gitName(table: Json, { key, isSafe, problem }: NameKey): string | null {
  if (!Object.hasOwn(table, key)) return null;
  const value = table[key];
  if (typeof value !== "string" || !isSafe(value.trim())) throw new InvalidValueError(problem);
  return value.trim();
}

function draftOf(table: Json): boolean {
  if (!Object.hasOwn(table, "draft")) return false;
  if (typeof table.draft !== "boolean") throw new InvalidValueError("git.draft: true or false");
  return table.draft;
}

function labelsOf(table: Json): string[] {
  if (!Object.hasOwn(table, "labels")) return [];
  if (!isNonEmptyTextList(table.labels)) {
    throw new InvalidValueError("git.labels: a list of strings");
  }
  return table.labels;
}

function setupOf(table: Json): string[] | null {
  if (!Object.hasOwn(table, "setup")) return null;
  try {
    return argvOf(table.setup);
  } catch (error) {
    if (error instanceof InvalidValueError) {
      throw new InvalidValueError(`git.setup: ${error.message}`);
    }
    throw error;
  }
}

function gitDeclOf(table: Json): GitDecl {
  const base = gitName(table, {
    key: "base",
    isSafe: isSafeRef,
    problem: "git.base: a valid non-empty branch name",
  });
  const remote = gitName(table, {
    key: "remote",
    isSafe: isSafeRemote,
    problem: "git.remote: a valid non-empty remote name",
  });
  const draft = draftOf(table);
  const labels = labelsOf(table);
  const setup = setupOf(table);
  const setupTimeout = secondsOf(table, {
    key: "setup_timeout",
    what: "git",
    fallback: DEFAULT_SETUP_TIMEOUT_S,
  });
  if (setupTimeout <= 0) {
    throw new InvalidValueError("git.setup_timeout: a positive number of seconds");
  }
  return {
    base,
    remote: remote ?? DEFAULT_REMOTE,
    draft,
    labels,
    setup,
    setupTimeoutS: setupTimeout,
  };
}

function commandsOf(table: Json): Map<string, CheckCommand> {
  const commands = new Map<string, CheckCommand>();
  for (const [name, value] of Object.entries(table)) {
    const what = `checks.${name}`;
    const check = tomlTable(value, what);
    if (!Object.hasOwn(check, "run")) throw new InvalidValueError(`${what}: no run`);
    const timeout = secondsOf(check, {
      key: "timeout",
      what,
      fallback: DEFAULT_CHECK_TIMEOUT_S,
    });
    const newOnly = check.new_only ?? false;
    if (typeof newOnly !== "boolean") {
      throw new InvalidValueError(
        `${what}.new_only: true or false, not ${JSON.stringify(newOnly)}`,
      );
    }
    commands.set(name, { argv: argvOf(check.run), timeoutS: timeout, newOnly });
  }
  return commands;
}

function stagingOf(table: Json): Staging | null {
  if (Object.keys(table).length === 0) return null;
  if (!Object.hasOwn(table, "run")) throw new InvalidValueError("staging: no run");
  if (!Object.hasOwn(table, "url")) throw new InvalidValueError("staging: no url");
  const env = Object.fromEntries(
    Object.entries(tomlTable(table.env ?? {}, "staging.env")).map(([name, value]) => [
      name,
      String(value),
    ]),
  );
  return {
    argv: argvOf(table.run),
    url: String(table.url),
    env,
    timeoutS: secondsOf(table, {
      key: "timeout",
      what: "staging",
      fallback: DEFAULT_STAGING_TIMEOUT_S,
    }),
  };
}

function flowsOf(table: Json): Map<string, Flow> {
  return new Map(
    Object.entries(table).map(([name, value]) => [
      name,
      declaredFlow(name, tomlTable(value, `flow ${name}`)),
    ]),
  );
}

export function parseChecks(text: string): Checks {
  const declared = parseToml(text);
  const commands = commandsOf(tomlTable(declared.checks ?? {}, "checks"));
  const staging = stagingOf(tomlTable(declared.staging ?? {}, "staging"));
  const flows = flowsOf(tomlTable(declared.flows ?? {}, "flows"));
  const holdRules = holdRulesOf(tomlTable(declared.change_gate ?? {}, "change_gate"));
  const git = Object.hasOwn(declared, "git") ? gitDeclOf(tomlTable(declared.git, "git")) : null;
  const autoApproveChange = declared.auto_approve_change === true;
  return { commands, autoApproveChange, staging, flows, holdRules, git };
}

export function fileOf(repo: string): string | null {
  return isFile(path.join(repo, CHECKS_FILE)) ? CHECKS_FILE : null;
}

export type ChecksRefusal = (dir: string) => string | null;

export const NEVER_REFUSED: ChecksRefusal = () => null;

export interface LoadOptions {
  readonly refusal: ChecksRefusal;
  readonly installed?: string;
}

const MAX_PARSED_FILES = 64;
const parsedFiles = new Map<string, Stamped<Checks>>();

function installedIn(repo: string, granted: string): Checks {
  const declared = parseChecks(granted);
  const present = [...declared.commands].filter(
    ([, { argv }]) => executableOf(repo, argv[0]) !== null,
  );
  return { ...declared, commands: new Map(present) };
}

export function load(repo: string, { refusal, installed = "" }: LoadOptions): Checks {
  const label = fileOf(repo);
  if (label === null) {
    return installed === "" || refusal(repo) !== null ? newChecks() : installedIn(repo, installed);
  }
  const refused = refusal(repo);
  if (refused !== null) throw new InvalidValueError(`${label}: ${refused}`);
  const file = path.join(repo, label);
  try {
    return readOnceSettled(parsedFiles, {
      file,
      read: () => parseChecks(readFileSync(file, "utf-8")),
      maxEntries: MAX_PARSED_FILES,
    });
  } catch (error) {
    if (error instanceof InvalidValueError) {
      throw new InvalidValueError(`${label}: ${error.message}`);
    }
    throw error;
  }
}

export function loadOrNone(repo: string, options: LoadOptions): Checks | null {
  try {
    return load(repo, options);
  } catch (error) {
    if (error instanceof InvalidValueError) return null;
    throw error;
  }
}

export function executableOf(repo: string, name: string): string | null {
  if (name.includes("/") || name.includes("\\")) {
    const extensions =
      process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : ["", ".exe", ".cmd", ".bat"];
    for (const extension of extensions) {
      const candidate = path.resolve(repo, name + extension);
      if (isFile(candidate)) return candidate;
    }
    return null;
  }
  return which(name);
}

interface Proposal {
  readonly name: string;
  readonly programs: readonly string[];
  readonly options: string;
  readonly isWanted: (repo: string) => boolean;
}

function textAtRoot(repo: string, name: string): string | null {
  const file = path.join(repo, name);
  return isFile(file) ? readFileSync(file, "utf-8") : null;
}

function inVirtualEnvironments(program: string): string[] {
  return [".venv", "venv"].flatMap((folder) =>
    ["Scripts", "bin"].map((programs) => `${folder}/${programs}/${program}`),
  );
}

const PROPOSALS: readonly Proposal[] = [
  {
    name: "tsc",
    programs: ["node_modules/.bin/tsc"],
    options: " --noEmit --pretty false",
    isWanted: (repo: string): boolean =>
      textAtRoot(repo, "tsconfig.json")?.includes('"references"') === false,
  },
  {
    name: "pyright",
    programs: inVirtualEnvironments("pyright"),
    options: "",
    isWanted: (): boolean => true,
  },
  {
    name: "mypy",
    programs: inVirtualEnvironments("mypy"),
    options: " .",
    isWanted: (repo: string): boolean =>
      textAtRoot(repo, "mypy.ini") !== null ||
      textAtRoot(repo, "pyproject.toml")?.includes("[tool.mypy]") === true,
  },
  {
    name: "ruff",
    programs: inVirtualEnvironments("ruff"),
    options: " check --no-fix --output-format concise .",
    isWanted: (): boolean => true,
  },
];

export function proposed(repo: string): string | null {
  const tables = PROPOSALS.flatMap(({ name, programs, options, isWanted }) => {
    const program = programs.find((candidate) => executableOf(repo, candidate) !== null);
    if (program === undefined || !isWanted(repo)) return [];
    return [`[checks.${name}]\nrun = "${program}${options}"\nnew_only = true\n`];
  });
  return tables.length === 0 ? null : tables.join("\n");
}

interface Suggestion {
  readonly markers: readonly string[];
  readonly programs: readonly string[];
  readonly advice: string;
}

const SUGGESTIONS: readonly Suggestion[] = [
  {
    markers: ["tsconfig.json"],
    programs: ["node_modules/.bin/tsc"],
    advice: "the typescript package, whose tsc checks the types",
  },
  {
    markers: ["pyproject.toml", "requirements.txt", "setup.py"],
    programs: ["ruff", "pyright", "mypy"].flatMap(inVirtualEnvironments),
    advice: "ruff (lint) and pyright or mypy (types), in a .venv of this folder",
  },
];

export function suggested(repo: string): string | null {
  const advice = SUGGESTIONS.filter(
    ({ markers, programs }) =>
      markers.some((marker) => isFile(path.join(repo, marker))) &&
      programs.every((program) => executableOf(repo, program) === null),
  ).map((suggestion) => suggestion.advice);
  if (advice.length === 0) return null;
  return (
    "no checker is installed in this folder, so nothing checks a change by itself. It could" +
    ` have ${advice.join("; and ")}. Ask the developer to add it: /trust then lists it, and` +
    " /trust on runs it after every change."
  );
}

export function findingsOf(output: string): Finding[] {
  const found: Finding[] = [];
  let header = "";
  for (const line of splitLines(output)) {
    if (line.trim() === "") continue;
    const isIndented = /^\s/.test(line);
    const unled = isIndented ? line.replace(INDENTED_POSITION, "$1") : line;
    const bare = unled.replace(LINE_POSITION, "");
    if (bare === line) {
      if (!isIndented) header = line.trim();
      continue;
    }
    const key = bare.replace(/\s+/g, " ").trim();
    found.push({ key: isIndented ? `${header}\n${key}` : key, line });
  }
  return found;
}

export function newFindings(before: readonly Finding[], after: readonly Finding[]): Finding[] {
  const unmatched = new Map<string, number>();
  for (const { key } of before) unmatched.set(key, (unmatched.get(key) ?? 0) + 1);
  return after.filter(({ key }) => {
    const left = unmatched.get(key) ?? 0;
    if (left > 0) unmatched.set(key, left - 1);
    return left === 0;
  });
}

function listed(findings: readonly Finding[]): string {
  const lines: string[] = [];
  let shownHeader = "";
  for (const { key, line } of findings) {
    const header = key.slice(0, Math.max(key.indexOf("\n"), 0));
    if (header !== "" && header !== shownHeader) lines.push(header);
    shownHeader = header;
    lines.push(line);
  }
  return lines.join("\n");
}

interface Comparison {
  readonly findings: readonly Finding[];
  readonly baseline: readonly Finding[] | undefined;
  readonly output: string;
}

function comparedWith({ findings, baseline, output }: Comparison): { ok: boolean; output: string } {
  if (baseline === undefined) {
    return { ok: false, output: `${NOTHING_TO_COMPARE}\n${output.slice(-FAILED_OUTPUT_CHARS)}` };
  }
  const fresh = newFindings(baseline, findings);
  const older = findings.length - fresh.length;
  if (fresh.length === 0) {
    return { ok: true, output: `no new findings (older ones, not listed: ${older})` };
  }
  const shown = listed(fresh).slice(0, FAILED_OUTPUT_CHARS);
  const rest = older > 0 ? `\n(older findings, not listed: ${older})` : "";
  return { ok: false, output: shown + rest };
}

export type JobUpdate = Omit<JobMsg, "type" | "channel" | "id">;

function monotonicS(): number {
  return performance.now() / 1000;
}

class CheckJob {
  private readonly name: string;
  private readonly report: (job: JobUpdate) => void;
  private readonly output: OutputReader;
  private readonly id: string = randomUUID();
  private readonly startedAt: number = unixNow();
  private reportedView = "";
  private reportedAtS: number = Number.NEGATIVE_INFINITY;
  private isLineOpen = false;

  constructor(name: string, command: string, report: (job: JobUpdate) => void) {
    this.name = name;
    this.report = report;
    this.output = reader(command);
  }

  start(): void {
    this.tell("running", this.output.view());
  }

  readonly update = (text: string): void => {
    if (text !== "") {
      this.output.feed(text);
      this.isLineOpen = !text.endsWith("\n");
    }
    const view = this.output.view();
    const isDue = monotonicS() - this.reportedAtS >= JOB_REPORT_PERIOD_S;
    if (isDue && JSON.stringify(view) !== this.reportedView) this.tell("running", view);
  };

  reused(): void {
    this.tell("done", { stage: "not run again" });
  }

  end(status: JobUpdate["status"], stage?: string): void {
    if (this.isLineOpen) this.output.feed("\n");
    const view = this.output.view();
    this.tell(status, stage === undefined ? view : { ...view, stage });
  }

  private tell(status: JobUpdate["status"], view: JobView | null): void {
    const ended = status === "running" ? {} : { ended: unixNow() };
    this.report({
      job: this.id,
      kind: "check",
      label: this.name,
      status,
      started: this.startedAt,
      ...ended,
      view,
    });
    this.reportedView = JSON.stringify(view);
    this.reportedAtS = monotonicS();
  }
}

interface CheckRound {
  readonly repo: string;
  readonly before: string | null;
  readonly signal: AbortSignal | undefined;
  readonly report: ((job: JobUpdate) => void) | undefined;
  readonly since: string | null;
  readonly passes: { key: string; output: string }[];
  readonly found: { key: string; findings: readonly Finding[] }[];
}

interface DeclaredCheck extends CheckCommand {
  readonly name: string;
}

interface Attempt {
  readonly ok: boolean | null;
  readonly output: string;
  readonly stage?: string;
}

async function attempt(
  { argv, timeoutS }: DeclaredCheck,
  round: CheckRound,
  job: CheckJob | null,
): Promise<Attempt> {
  try {
    const executable = executableOf(round.repo, argv[0]);
    if (executable === null) throw new Error(`not found: ${argv[0]}`);
    const done = await runToEnd(executable, argv.slice(1), {
      cwd: round.repo,
      timeoutMs: timeoutS * 1000,
      signal: round.signal,
      onOutput: job?.update,
    });
    return { ok: done.exitCode === 0, output: done.output.trim() };
  } catch (error) {
    if (isAbort(error)) {
      job?.end("cancelled");
      throw error;
    }
    if (error instanceof Error && error.name === "TimeoutError") {
      const late = `timed out after ${timeoutS}s`;
      return { ok: false, output: late, stage: late };
    }
    const why = `could not run: ${errorText(error)}`;
    return { ok: null, output: why, stage: why };
  }
}

function reusablePass(key: string, before: string | null): PassedCheck | null {
  const passed = passedChecks.get(key);
  if (!before || passed === undefined || passed.fingerprint !== before) return null;
  return monotonicS() - passed.passedAtS < PASS_REUSED_FOR_S ? passed : null;
}

async function runCheck(check: DeclaredCheck, round: CheckRound): Promise<CheckResult> {
  const { name, argv } = check;
  const key = JSON.stringify([path.resolve(round.repo), name, argv]);
  const job = round.report ? new CheckJob(name, argv.join(" "), round.report) : null;
  const passed = reusablePass(key, round.before);
  if (passed !== null) {
    const output = `${passed.output}\n(not run again: it passed on these same files)`;
    job?.reused();
    return { name, ok: true, output: output.slice(-PASSED_OUTPUT_CHARS), reused: true };
  }
  job?.start();
  const { ok, output, stage } = await attempt(check, round, job);
  if (ok === null) {
    job?.end("failed", stage);
    return { name, ok, output };
  }
  const findings = check.newOnly ? findingsOf(output) : [];
  const verdict =
    ok || findings.length === 0
      ? { ok, output: output.slice(-(ok ? PASSED_OUTPUT_CHARS : FAILED_OUTPUT_CHARS)) }
      : comparedWith({
          findings,
          baseline: baselines.get(JSON.stringify([key, round.since])),
          output,
        });
  job?.end(verdict.ok ? "done" : "failed", stage);
  passedChecks.delete(key);
  if (ok) round.passes.push({ key, output: verdict.output });
  if (check.newOnly && (ok || findings.length > 0)) round.found.push({ key, findings });
  return { name, ...verdict };
}

const FINGERPRINT_FRESH_FOR_MS = 1000;

export interface TakenFingerprint {
  readonly value: string | null;
  readonly takenAtMs: number;
}

export interface RunOptions {
  readonly declared: Checks;
  readonly signal?: AbortSignal;
  readonly report?: (job: JobUpdate) => void;
  readonly before?: TakenFingerprint;
  readonly since?: string | null;
}

async function fingerprintBefore(
  repo: string,
  taken: TakenFingerprint | undefined,
): Promise<string | null> {
  const isFresh =
    taken !== undefined && performance.now() - taken.takenAtMs < FINGERPRINT_FRESH_FOR_MS;
  return isFresh ? taken.value : fingerprint(repo);
}

async function rememberPasses({ repo, before, passes }: CheckRound): Promise<void> {
  if (!before || passes.length === 0 || (await fingerprint(repo)) !== before) return;
  for (const { key, output } of passes) {
    const value = { fingerprint: before, passedAtS: monotonicS(), output };
    setBounded(passedChecks, { key, value }, MAX_PASSED_CHECKS);
  }
}

async function rememberFindings(
  { repo, found }: CheckRound,
  treeBefore: string | null,
): Promise<void> {
  if (treeBefore === null || found.length === 0) return;
  if ((await workingTreeId(repo)) !== treeBefore) return;
  for (const { key, findings } of found) {
    if (findings.length > MAX_BASELINE_FINDINGS) continue;
    const entry = { key: JSON.stringify([key, treeBefore]), value: findings };
    setBounded(baselines, entry, MAX_BASELINES);
  }
}

export async function runChecks(
  repo: string,
  { declared, signal, report, before: taken, since = null }: RunOptions,
): Promise<CheckResult[]> {
  const before = await fingerprintBefore(repo, taken);
  const isComparing = [...declared.commands.values()].some((command) => command.newOnly);
  const treeBefore = isComparing ? await workingTreeId(repo) : null;
  const round: CheckRound = { repo, before, signal, report, since, passes: [], found: [] };
  const results: CheckResult[] = [];
  for (const [name, command] of declared.commands) {
    signal?.throwIfAborted();
    results.push(await runCheck({ name, ...command }, round));
  }
  await rememberPasses(round);
  await rememberFindings(round, treeBefore);
  return results;
}

export interface ServeOptions {
  readonly signal?: AbortSignal;
  readonly fetchFn?: typeof fetch;
}

async function isAnswering(
  url: string,
  { signal, fetchFn = fetch }: ServeOptions,
): Promise<boolean> {
  try {
    const limit = AbortSignal.timeout(ANSWER_TIMEOUT_MS);
    const response = await fetchFn(url, {
      signal: signal ? AbortSignal.any([limit, signal]) : limit,
    });
    await response.body?.cancel();
  } catch {
    return false;
  }
  return true;
}

async function launchApp(
  repo: string,
  staging: Staging,
  output: OutputFile,
): Promise<ChildProcess> {
  const executable = executableOf(repo, staging.argv[0]);
  if (executable === null) throw new StagingError(`not found: ${staging.argv[0]}`);
  try {
    return await launch(executable, staging.argv.slice(1), {
      cwd: repo,
      env: { ...process.env, ...staging.env },
      stdio: ["ignore", output.descriptor, output.descriptor],
    });
  } catch (error) {
    throw new StagingError(`could not run: ${errorText(error)}`);
  }
}

interface StartingApp {
  readonly app: ChildProcess;
  readonly staging: Staging;
  readonly output: OutputFile;
  readonly options: ServeOptions;
}

async function untilAnswering({ app, staging, output, options }: StartingApp): Promise<void> {
  const { signal } = options;
  const deadlineS = monotonicS() + staging.timeoutS;
  while (!(await isAnswering(staging.url, options))) {
    signal?.throwIfAborted();
    const hasExited = app.exitCode !== null || app.signalCode !== null;
    if (hasExited || monotonicS() > deadlineS) {
      const tail = output.readAll().trim().slice(-PASSED_OUTPUT_CHARS);
      const why = hasExited
        ? `exited with code ${app.exitCode ?? app.signalCode}`
        : `no answer at ${staging.url} after ${staging.timeoutS}s`;
      throw new StagingError(why + (tail !== "" ? `: ${tail}` : ""));
    }
    await sleep(ANSWER_POLL_MS, signal);
  }
}

export async function serve<Result>(
  repo: string,
  staging: Staging,
  body: () => Promise<Result>,
  options: ServeOptions = {},
): Promise<Result> {
  options.signal?.throwIfAborted();
  if (await isAnswering(staging.url, options))
    throw new StagingError(`something already answers at ${staging.url}: stop it first`);
  const output = outputFile();
  try {
    const app = await launchApp(repo, staging, output);
    try {
      await untilAnswering({ app, staging, output, options });
      return await body();
    } finally {
      await stopProcessTree(app);
    }
  } finally {
    output.dispose();
  }
}
