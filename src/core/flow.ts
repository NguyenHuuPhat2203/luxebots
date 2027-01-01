import type { FileDiff } from "../std/difflib.ts";
import { splitLines } from "../std/text.ts";
import type { SquadKind } from "./wire.ts";

export const CHECKS_FILE = ".luxebots/checks.toml";

export function checksFileIn(files: readonly string[]): string | null {
  for (const file of files) {
    const normalized: string = file.replaceAll("\\", "/").toLowerCase();
    if (normalized === CHECKS_FILE) {
      return normalized;
    }
  }
  return null;
}

export const STEPS = ["spec", "plan", "code", "qa", "security"] as const;
export const GATES = ["spec", "plan", "change", "bugs", "done"] as const;

export type Step = (typeof STEPS)[number];
export type Gate = (typeof GATES)[number];

const GATE_NAMES: Record<SquadKind, Readonly<Partial<Record<string, string>>>> = {
  software: {},
  research: {
    spec: "question",
    change: "experiment",
    bugs: "method review",
    done: "report",
  },
};

export const gateName = (gate: string, squad: SquadKind = "software"): string =>
  GATE_NAMES[squad][gate] ?? gate;

export class Flow {
  readonly steps: readonly Step[];
  readonly gates: readonly Gate[];
  readonly description: string;

  constructor(steps: readonly Step[] = STEPS, gates: readonly Gate[] = GATES, about = "") {
    this.steps = steps;
    this.gates = gates;
    this.description = about;
  }

  toString(): string {
    const summary = `${this.steps.join(" → ")}; a human signs at ${this.gates.join(", ")}`;
    return this.description !== "" ? `${summary} (${this.description})` : summary;
  }
}

interface SetExpression {
  readonly source: string;
  readonly closedAt: number;
}

function setExpressionAt(pattern: string, openedAt: number): SetExpression | null {
  let closedAt: number = openedAt + 1;
  if (pattern[closedAt] === "!") {
    closedAt++;
  }
  if (pattern[closedAt] === "]") {
    closedAt++;
  }
  while (closedAt < pattern.length && pattern[closedAt] !== "]") {
    closedAt++;
  }
  if (closedAt >= pattern.length) {
    return null;
  }
  const members: string = pattern.slice(openedAt + 1, closedAt).replaceAll("\\", "\\\\");
  const leadingBracketEscaped: string = negatedSet(members).replace(/^(\^?)\]/, "$1\\]");
  return { source: `[${leadingBracketEscaped}]`, closedAt };
}

function negatedSet(members: string): string {
  if (members.startsWith("!")) {
    return `^${members.slice(1)}`;
  }
  return members.startsWith("^") ? `\\${members}` : members;
}

function globSource(pattern: string): string {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const character: string = pattern.charAt(i);
    if (character === "*") {
      source += ".*";
    } else if (character === "?") {
      source += ".";
    } else if (character === "[") {
      const set: SetExpression | null = setExpressionAt(pattern, i);
      source += set?.source ?? "\\[";
      i = set?.closedAt ?? i;
    } else {
      source += character.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    }
  }
  return `^${source}$`;
}

export function fnmatch(
  name: string,
  pattern: string,
  { ignoreCase = false }: { readonly ignoreCase?: boolean } = {},
): boolean {
  return new RegExp(globSource(pattern), ignoreCase ? "is" : "s").test(name);
}

function matchesPattern(file: string, pattern: string): boolean {
  const normalized: string = file.replaceAll("\\", "/");
  const ignoreCase: boolean = process.platform === "win32";
  if (!pattern.includes("/")) {
    const baseName: string = normalized.slice(normalized.lastIndexOf("/") + 1);
    return fnmatch(baseName, pattern, { ignoreCase });
  }
  const rooted: string = pattern.endsWith("/") ? `${pattern}**` : pattern;
  const matches = (glob: string): boolean => fnmatch(normalized, glob, { ignoreCase });
  return matches(rooted) || (rooted.startsWith("**/") && matches(rooted.slice(3)));
}

export class HoldRules {
  readonly paths: readonly string[];
  readonly maxFiles: number | null;

  constructor(paths: readonly string[] = [], maxFiles: number | null = null) {
    this.paths = paths;
    this.maxFiles = maxFiles;
  }

  reasonsToHold(files: string[]): string[] {
    const reasons: string[] = [];
    for (const file of files) {
      const hit: string | undefined = this.paths.find((pattern) => matchesPattern(file, pattern));
      if (hit !== undefined) {
        reasons.push(`touches ${file} (${hit})`);
      }
    }
    if (this.maxFiles !== null && files.length > this.maxFiles) {
      reasons.push(`changes ${files.length} files (more than ${this.maxFiles})`);
    }
    return reasons;
  }
}

export interface CheckResult {
  name: string;
  ok: boolean | null;
  output: string;
  reused?: boolean;
}

export const checkVerdict = (ok: boolean | null): string => {
  if (ok === null) {
    return "not run";
  }
  return ok ? "passed" : "FAILED";
};

export function checksText(results: CheckResult[]): string {
  const lines: string[] = [];
  for (const check of results) {
    lines.push(`- ${check.name}: ${checkVerdict(check.ok)}`);
    if (check.ok !== true && check.output !== "") {
      lines.push(...splitLines(check.output).map((line) => `  ${line}`));
    }
  }
  return lines.join("\n");
}

const TEST_FILE_PATTERN =
  /(^|\/)(tests?|__tests__|spec)\/|(^|\/)(test_[^/]+|conftest\.py)$|_test\.[\p{L}\p{N}_]+$|\.(test|spec)\.[\p{L}\p{N}_]+$/u;
const SILENCED_CHECK_PATTERN =
  /noqa|type:\s*ignore|pyright:\s*ignore|pylint:\s*disable|eslint-disable|biome-ignore|oxlint-disable|@ts-(ignore|expect-error|nocheck)|nolint|#\[allow\(|@SuppressWarnings|pragma: no cover|(?<![\p{L}\p{N}_])(it|test|describe)\.skip(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])x(it|describe)\(|pytest\.mark\.(skip|xfail)|unittest\.skip|@(Disabled|Ignore)(?![\p{L}\p{N}_])/u;
const CHECK_CONFIG_PATTERNS: readonly string[] = [
  "pyproject.toml",
  "setup.cfg",
  "tox.ini",
  "pytest.ini",
  "mypy.ini",
  ".coveragerc",
  ".flake8",
  ".pylintrc",
  "ruff.toml",
  ".ruff.toml",
  ".eslintrc*",
  "eslint.config.*",
  ".prettierrc*",
  "jest.config.*",
  "vitest.config.*",
  "tsconfig*.json",
  "biome.json*",
  ".golangci.y*ml",
  "phpunit.xml*",
];
const MAX_SILENCED_SHOWN = 5;
const MAX_SILENCED_LINE_CHARS = 120;

interface Signals {
  held: string[];
  hints: string[];
}

function addFileSignals({ file, removed, added }: FileDiff, found: Signals): void {
  const size = `(-${removed.length} +${added.length})`;
  if (TEST_FILE_PATTERN.test(file)) {
    if (removed.length > 0) {
      found.held.push(`edits tests: ${file} ${size}`);
    } else if (added.length > 0) {
      found.hints.push(`adds tests: ${file} (+${added.length})`);
    }
  }
  const baseName: string = file.slice(file.lastIndexOf("/") + 1);
  const isCheckConfig: boolean = CHECK_CONFIG_PATTERNS.some((pattern) =>
    fnmatch(baseName, pattern),
  );
  if (isCheckConfig && (removed.length > 0 || added.length > 0)) {
    found.held.push(`edits check config: ${file} ${size}`);
  }
}

function silencedLines({ file, added }: FileDiff): string[] {
  return added
    .filter((line) => SILENCED_CHECK_PATTERN.test(line))
    .map((line) => `silences a check: ${file}: ${line.trim().slice(0, MAX_SILENCED_LINE_CHARS)}`);
}

export function signals(diffs: FileDiff[]): Signals {
  const found: Signals = { held: [], hints: [] };
  const silenced: string[] = [];
  for (const diff of diffs) {
    addFileSignals(diff, found);
    silenced.push(...silencedLines(diff));
  }
  found.held.push(...silenced.slice(0, MAX_SILENCED_SHOWN));
  const unlisted: number = silenced.length - MAX_SILENCED_SHOWN;
  if (unlisted > 0) {
    found.held.push(`...and ${unlisted} more silenced`);
  }
  return found;
}

export const gateKey = (gate: string, taskId: string | null): string =>
  `gate:${gate}:${taskId ?? ""}`;

export interface GateOfTask {
  readonly gate: string;
  readonly taskId: string | null;
}

export function gateOfKey(key: string): GateOfTask | null {
  const match: RegExpExecArray | null = /^gate:([^:]*):(.*)$/s.exec(key);
  if (match === null) {
    return null;
  }
  const [, gate = "", taskId = ""] = match;
  return { gate, taskId: taskId === "" ? null : taskId };
}

export interface Judged {
  changed: boolean;
  results: readonly CheckResult[];
  autoApprove: boolean;
  keepsGate: boolean;
  held: readonly string[];
}

export interface SelfPass {
  ground: "checks" | "flow" | null;
  reason: string;
  pass: boolean;
}

function passingGround({ changed, results, autoApprove, keepsGate }: Judged): SelfPass["ground"] {
  if (!(changed && results.every((check) => check.ok === true))) {
    return null;
  }
  if (results.length > 0 && autoApprove) {
    return "checks";
  }
  return keepsGate ? null : "flow";
}

export function selfPass(judged: Judged): SelfPass {
  const ground: SelfPass["ground"] = passingGround(judged);
  const why: string =
    ground === "checks"
      ? `checks passed: ${judged.results.map((check) => check.name).join(", ")}`
      : "";
  return { ground: ground, reason: why, pass: ground !== null && judged.held.length === 0 };
}
