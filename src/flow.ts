/**
 * What a repo's `checks.toml` says about the gated flow, as plain values: the steps and gates,
 * a `Flow` (which steps a feature runs, where a human signs), the `ChangeGate` that keeps a
 * change for a human, and the result of a check with its text. Pure: no files, no processes.
 */
import { splitLines } from "./compat.ts";

export const FILE = ".luxebots/checks.toml";
/** The file hrstcrew's repos have: read when there is no `FILE`. */
export const OLD_FILE = ".hrstcrew/checks.toml";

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

/** Python's `fnmatch.fnmatch`: `*` crosses folders; Windows ignores case, as `normcase` does. */
function fnmatch(name: string, pattern: string): boolean {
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
  return new RegExp(`^${re}$`, process.platform === "win32" ? "is" : "s").test(name);
}

/**
 * A pattern without a slash matches a file's name in any folder; one with a slash the
 * path from the repo root, `*` crossing folders (a trailing slash: all below it, a leading
 * `**` + `/`: also at the root).
 */
function matches(file: string, pattern: string): boolean {
  const norm = file.replaceAll("\\", "/");
  if (!pattern.includes("/")) return fnmatch(norm.slice(norm.lastIndexOf("/") + 1), pattern);
  const p = pattern.endsWith("/") ? `${pattern}**` : pattern;
  return fnmatch(norm, p) || (p.startsWith("**/") && fnmatch(norm, p.slice(3)));
}

/**
 * What keeps a coder's change at its gate for a human, even when its checks pass and
 * the repo lets green changes through, or its flow keeps no change gate.
 */
export class ChangeGate {
  readonly paths: readonly string[];
  readonly max_files: number | null;

  constructor(paths: readonly string[] = [], max_files: number | null = null) {
    this.paths = paths;
    this.max_files = max_files;
  }

  /** Why a change of these repo-relative files waits for a human; empty: nothing. */
  held(files: string[]): string[] {
    const out: string[] = [];
    for (const f of files) {
      const hit = this.paths.find((p) => matches(f, p));
      if (hit !== undefined) out.push(`touches ${f} (${hit})`);
    }
    if (this.max_files !== null && files.length > this.max_files) {
      out.push(`changes ${files.length} files (more than ${this.max_files})`);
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

/** `- tests: passed` / `- tests: FAILED` with its output indented, for a human or a model. */
export function text(results: CheckResult[]): string {
  const lines: string[] = [];
  for (const c of results) {
    lines.push(`- ${c.name}: ${c.ok === true ? "passed" : c.ok === false ? "FAILED" : "not run"}`);
    if (c.ok !== true && c.output !== "") {
      lines.push(...splitLines(c.output).map((ln) => `  ${ln}`));
    }
  }
  return lines.join("\n");
}
