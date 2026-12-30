/**
 * What a repo's `checks.toml` says about the gated flow, as plain values: the steps and gates,
 * a `Flow` (which steps a feature runs, where a human signs), the `HoldRules` that keep a
 * change for a human (`signals` reads a change's diff for what to keep), and the result of a
 * check with its text. Pure: no files, no processes.
 */
import { splitLines } from "../std/compat.ts";
import type { FileDiff } from "../std/difflib.ts";

export const CHECKS_FILE = ".luxebots/checks.toml";

/**
 * The checks file among `files` (repo-relative), or null. A change that edits it runs no
 * check and waits for a human: a check is a command, so a person reads it before it runs.
 */
export function checksFileIn(files: readonly string[]): string | null {
  for (const f of files) {
    const p = f.replaceAll("\\", "/").toLowerCase();
    if (p === CHECKS_FILE) return p;
  }
  return null;
}

export const STEPS = ["spec", "plan", "code", "qa", "security"] as const; // of the gated flow, in the order they run
export const GATES = ["spec", "plan", "change", "bugs", "done"] as const; // where a human signs

/** Which steps of the gated flow a feature runs, and at which gates a human signs. */
export class Flow {
  readonly steps: readonly string[];
  readonly gates: readonly string[];
  readonly about: string;

  constructor(steps: readonly string[] = STEPS, gates: readonly string[] = GATES, about = "") {
    this.steps = steps;
    this.gates = gates;
    this.about = about;
  }

  toString(): string {
    const said = `${this.steps.join(" → ")}; a human signs at ${this.gates.join(", ")}`;
    return this.about !== "" ? `${said} (${this.about})` : said;
  }
}

/**
 * Python's `fnmatch.fnmatch`: `*` crosses folders; `ignoreCase` is what `normcase` does on
 * Windows. Throws a `SyntaxError` for a set that cannot match, such as `[z-a]`.
 */
export function fnmatch(name: string, pattern: string, ignoreCase: boolean): boolean {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") {
      re += ".*";
    } else if (c === "?") {
      re += ".";
    } else if (c === "[") {
      let j = i + 1;
      if (pattern[j] === "!") j++;
      if (pattern[j] === "]") j++;
      while (j < pattern.length && pattern[j] !== "]") j++;
      if (j >= pattern.length) {
        re += "\\[";
      } else {
        let set = pattern.slice(i + 1, j).replaceAll("\\", "\\\\");
        set = set[0] === "!" ? `^${set.slice(1)}` : set[0] === "^" ? `\\${set}` : set;
        set = set.replace(/^(\^?)\]/, "$1\\]"); // a `]` first in the set is a letter, as in Python
        re += `[${set}]`;
        i = j;
      }
    } else {
      re += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`, ignoreCase ? "is" : "s").test(name);
}

/**
 * A pattern without a slash matches a file's name in any folder; one with a slash the
 * path from the repo root, `*` crossing folders (a trailing slash: all below it, a leading
 * `**` + `/`: also at the root).
 */
function matchesPattern(file: string, pattern: string): boolean {
  const norm = file.replaceAll("\\", "/");
  const ignoreCase = process.platform === "win32";
  if (!pattern.includes("/")) {
    return fnmatch(norm.slice(norm.lastIndexOf("/") + 1), pattern, ignoreCase);
  }
  const p = pattern.endsWith("/") ? `${pattern}**` : pattern;
  const all = (q: string) => fnmatch(norm, q, ignoreCase);
  return all(p) || (p.startsWith("**/") && all(p.slice(3)));
}

/**
 * What keeps a coder's change at its gate for a human, even when its checks pass and
 * the repo lets green changes through, or its flow keeps no change gate.
 */
export class HoldRules {
  readonly paths: readonly string[];
  readonly maxFiles: number | null;

  constructor(paths: readonly string[] = [], maxFiles: number | null = null) {
    this.paths = paths;
    this.maxFiles = maxFiles;
  }

  /** Why a change of these repo-relative files waits for a human; empty: nothing. */
  held(files: string[]): string[] {
    const out: string[] = [];
    for (const f of files) {
      const hit = this.paths.find((p) => matchesPattern(f, p));
      if (hit !== undefined) out.push(`touches ${f} (${hit})`);
    }
    if (this.maxFiles !== null && files.length > this.maxFiles) {
      out.push(`changes ${files.length} files (more than ${this.maxFiles})`);
    }
    return out;
  }
}

/** One result of `checks.run`: `ok` null = could not be run (not the change's fault). */
export interface CheckResult {
  name: string;
  ok: boolean | null;
  output: string;
  reused?: boolean;
}

/** `passed`, `FAILED` or `not run`: a check's `ok` in words. */
export const checkVerdict = (ok: boolean | null): string =>
  ok === true ? "passed" : ok === false ? "FAILED" : "not run";

/** `- tests: passed` / `- tests: FAILED` with its output indented, for a human or a model. */
export function text(results: CheckResult[]): string {
  const lines: string[] = [];
  for (const c of results) {
    lines.push(`- ${c.name}: ${checkVerdict(c.ok)}`);
    if (c.ok !== true && c.output !== "") {
      lines.push(...splitLines(c.output).map((ln) => `  ${ln}`));
    }
  }
  return lines.join("\n");
}

/**
 * How the keys and tokens that must never be written down begin, by whose they are: what
 * `redactTokens` removes from text that leaves the machine, and what a chat refuses to take.
 */
export const TOKEN_PREFIXES = {
  anthropic: ["sk-ant-"],
  slack: ["xoxb-", "xoxp-", "xapp-"],
  googleSecret: ["GOCSPX-"],
  googleKey: ["AIza"],
  git: [
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "ghr_",
    "github_pat_",
    "glpat-",
    "gldt-",
    "glrt-",
    "gloas-",
  ],
  aws: ["AKIA"],
} as const;

const TOKEN = new RegExp(
  `(?:${Object.values(TOKEN_PREFIXES).flat().join("|")})[A-Za-z0-9_-]*`,
  "g",
);

/** `text` with every token (a prefix of `TOKEN_PREFIXES` and the run after it) replaced by `[redacted]`. */
export const redactTokens = (text: string): string => text.replace(TOKEN, "[redacted]");

// A test file, or one in a tests folder
const TESTS =
  /(^|\/)(tests?|__tests__|spec)\/|(^|\/)(test_[^/]+|conftest\.py)$|_test\.[\p{L}\p{N}_]+$|\.(test|spec)\.[\p{L}\p{N}_]+$/u;
// A line that switches a check off for some code: the exceptions an agent adds are where
// a review starts (Böckeler, "Maintainability sensors for coding agents", 2026-05-27).
const SILENCED =
  /noqa|type:\s*ignore|pyright:\s*ignore|pylint:\s*disable|eslint-disable|@ts-(ignore|expect-error|nocheck)|nolint|#\[allow\(|@SuppressWarnings|pragma: no cover|(?<![\p{L}\p{N}_])(it|test|describe)\.skip(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])x(it|describe)\(|pytest\.mark\.(skip|xfail)|unittest\.skip|@(Disabled|Ignore)(?![\p{L}\p{N}_])/u;
// Where checks are tuned: thresholds, rules, what a test run covers.
const CONFIG = [
  "pyproject.toml", "setup.cfg", "tox.ini", "pytest.ini", "mypy.ini", ".coveragerc", ".flake8",
  ".pylintrc", "ruff.toml", ".ruff.toml", ".eslintrc*", "eslint.config.*", ".prettierrc*",
  "jest.config.*", "vitest.config.*", "tsconfig*.json", "biome.json*", ".golangci.y*ml",
  "phpunit.xml*",
]; // biome-ignore format: patterns packed as in Python
const MAX_SILENCED_SHOWN = 5; // silenced lines listed on a slip, at most

/**
 * What a human should look at in a change, read from its diff alone -> `held`: what keeps it
 * at its gate for a human (an existing test changed, a check silenced, a check's config
 * edited); `hints`: what is only worth knowing (tests added).
 */
export function signals(diffs: FileDiff[]): { held: string[]; hints: string[] } {
  const held: string[] = [];
  const hints: string[] = [];
  const silenced: string[] = [];
  for (const { file, removed, added } of diffs) {
    const size = `(-${removed.length} +${added.length})`;
    if (TESTS.test(file)) {
      if (removed.length > 0) held.push(`edits tests: ${file} ${size}`);
      else if (added.length > 0) hints.push(`adds tests: ${file} (+${added.length})`);
    }
    const base = file.slice(file.lastIndexOf("/") + 1);
    // case-sensitive on every platform
    if (CONFIG.some((c) => fnmatch(base, c, false)) && (removed.length > 0 || added.length > 0)) {
      held.push(`edits check config: ${file} ${size}`);
    }
    for (const ln of added) {
      if (SILENCED.test(ln)) silenced.push(`silences a check: ${file}: ${ln.trim().slice(0, 120)}`);
    }
  }
  const more = silenced.length - MAX_SILENCED_SHOWN;
  return {
    held: [
      ...held,
      ...silenced.slice(0, MAX_SILENCED_SHOWN),
      ...(more > 0 ? [`...and ${more} more silenced`] : []),
    ],
    hints,
  };
}

/**
 * What the answer to a feature's gate names in its channel: `gate:<gate>:<task id or empty>`.
 * Every slip's key starts with its kind (a chat's change is `change:<id>`, a tool call
 * `tool:<call>`), so a key says by itself whose it is.
 */
export const gateKey = (gate: string, taskId: string | null): string =>
  `gate:${gate}:${taskId ?? ""}`;

/** The gate and the task a `gateKey` names; null for any other slip's key. */
export function gateOfKey(key: string): [gate: string, task_id: string | null] | null {
  const m = /^gate:([^:]*):(.*)$/s.exec(key);
  return m === null ? null : [m[1], m[2] === "" ? null : m[2]];
}

/** What a change is judged on: see `selfPass`. */
export interface Judged {
  /** the change wrote something (a run that changed nothing is for a person to read) */
  changed: boolean;
  /** what the repo's checks said about it; none when it declares none or none ran */
  results: readonly CheckResult[];
  /** the repo lets a change that passes its checks skip its gate (`auto_approve_change`) */
  auto: boolean;
  /** the place the change is judged keeps a human gate for it (a feature's flow may keep none) */
  keepsGate: boolean;
  /** what keeps it for a human whatever the checks say (`HoldRules`, `signals`) */
  held: readonly string[];
}

/**
 * Whether a change passes on its own, for a feature's change gate and a chat's change alike.
 * `by`: what would let it pass (`checks`: they all passed and the repo opted in; `flow`: the
 * flow keeps no gate and no check failed or could not run), null: nothing, a person looks;
 * `why`: the checks that passed (empty for `flow`: the caller names its flow). `pass` = `by` and nothing held.
 */
export function selfPass(j: Judged): { by: "checks" | "flow" | null; why: string; pass: boolean } {
  let by: "checks" | "flow" | null = null;
  let why = "";
  if (j.changed && j.results.every((c) => c.ok === true)) {
    if (j.results.length > 0 && j.auto) {
      by = "checks";
      why = `checks passed: ${j.results.map((c) => c.name).join(", ")}`;
    } else if (!j.keepsGate) {
      by = "flow";
    }
  }
  return { by, why, pass: by !== null && j.held.length === 0 };
}
