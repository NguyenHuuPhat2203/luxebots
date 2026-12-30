/**
 * What a known CLI's output says, read without a model: a test run's pass count, the errors a type check
 * found, a build's time. `reader` takes a command's text as it comes; `viewOf` reads a finished output.
 * The views are `JobView`s (`wire.ts`): the harness's live checks and the chat's Bash blocks show them.
 * Pure: no I/O, no clock.
 */
import type { JobView } from "../core/wire.ts";

type Stat = { label: string; value: string };
type Meter = NonNullable<JobView["meter"]>;
type Kind = "error" | "warning";

/** One command's output, fed as it comes; `view()` at any time. A last line with no newline yet is not read by a CLI's rules. */
export interface OutputReader {
  feed(text: string): void;
  view(): JobView | null;
}

/** A CLI the module knows: the command that runs it, and what its output says so far. */
interface CliReader {
  /** Prefixes a stat label another tool's stat shares. */
  name: string;
  cmd: RegExp;
  active: boolean;
  /** Reads one line; true when the line is worth showing as the stage. */
  line(l: string): boolean;
  /** A `Found N errors.` or `Found N warnings.` line that is this tool's. */
  found?(kind: Kind, n: number): void;
  meter?: Meter;
  stats(): Stat[];
  glance?: string;
}

const STAGE_MAX = 200;
const STATS_MAX = 6;
const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const FOUND = /^Found (\d+) (error|warning)s?\.$/;
const CHECKED = /^Checked (\d+) files? in /;
const RUFF_LINE = /^\S+:\d+:\d+: [A-Z]+\d+ |^All checks passed!$|^\[\*\] \d+ fixable/;

/** A line as a terminal shows it: no colour codes, and a progress line redrawn with `\r` keeps its last draw. */
function clean(raw: string): string {
  const s = raw.replace(ANSI, "").replace(/\r+$/, "");
  return s.slice(s.lastIndexOf("\r") + 1);
}

/** `node --test`, `npm test`: the spec reporter's ✔ ✖ ﹣ lines and its `ℹ` summary. */
function nodeTest(): CliReader {
  let pass = 0;
  let fail = 0;
  let skipped = 0;
  let total: number | null = null;
  let seen = false;
  let over = false; // the summary or the failing-tests list came: the lines before it were counted
  const suites: string[] = [];
  const tool: CliReader = {
    name: "node",
    cmd: /\bnode\b.*--test\b|\bnpm\s+(?:run\s+)?test\b|\bnpm\s+t\b/,
    active: false,
    line(l) {
      const sum = /^ℹ (tests|pass|fail|skipped) (\d+)$/.exec(l);
      if (sum) {
        const n = Number(sum[2]);
        if (sum[1] === "tests") total = n;
        else if (sum[1] === "pass") pass = n;
        else if (sum[1] === "fail") fail = n;
        else skipped = n;
        tool.active = seen = over = true;
        return false;
      }
      if (/^✖ failing tests:/.test(l)) {
        over = true;
        return false;
      }
      const m = /^(\s*)([▶✔✖﹣]) (.+)$/.exec(l);
      if (!m || over) return false;
      const [, indent, mark, rest] = m;
      const hasTime = / \(\d+(?:\.\d+)?ms\)/.test(rest);
      if (mark !== "﹣" && !hasTime && mark !== "▶") return false;
      const name = rest.replace(/ \(\d+(?:\.\d+)?ms\).*$/, "").replace(/ # (?:SKIP|TODO).*$/, "");
      const key = indent + name;
      if (mark === "▶") {
        suites.push(key);
        return false;
      }
      const open = suites.lastIndexOf(key);
      if (open >= 0) {
        suites.length = open; // a suite closing, not a test
        return false;
      }
      tool.active = seen = true;
      if (mark === "✔") pass++;
      else if (mark === "✖") fail++;
      else skipped++;
      return true;
    },
    get meter() {
      return seen ? { label: "tests passed", done: pass, total } : undefined;
    },
    stats() {
      if (!seen) return [];
      const out = [{ label: "fail", value: String(fail) }];
      if (skipped > 0) out.push({ label: "skipped", value: String(skipped) });
      return out;
    },
  };
  return tool;
}

/** pytest: `-v` lines (`PASSED`), dot lines, `[ 45%]`, and the `== 3 failed, 120 passed in 4.20s ==` summary. */
function pytest(): CliReader {
  const n = { passed: 0, failed: 0, skipped: 0, errors: 0 };
  let total: number | null = null;
  let pct: number | null = null;
  let seen = false;
  const tool: CliReader = {
    name: "pytest",
    cmd: /\bpytest\b/,
    active: false,
    line(l) {
      if (/^=+ test session starts =+$/.test(l)) {
        tool.active = true;
        return false;
      }
      const percent = /\[\s*(\d+)%\]\s*$/.exec(l);
      const v = /^\S+::.+?\s+(PASSED|FAILED|SKIPPED|ERROR)\b/.exec(l);
      const dots = /^\S+\.py\s+([.FEsxX]+)\s*(?:\[\s*\d+%\]\s*)?$/.exec(l);
      if (v || dots) {
        tool.active = seen = true;
        if (percent) pct = Number(percent[1]);
        for (const c of v ? [v[1]] : [...(dots as RegExpExecArray)[1]]) {
          if (c === "PASSED" || c === ".") n.passed++;
          else if (c === "FAILED" || c === "F") n.failed++;
          else if (c === "ERROR" || c === "E") n.errors++;
          else if (c === "SKIPPED" || c === "s") n.skipped++;
        }
        return true;
      }
      const sum = /^(=*) ?(\d+ [a-z]+(?:, \d+ [a-z]+)*) in \d+(?:\.\d+)?s\b/.exec(l);
      if (!sum || !(sum[1] || tool.active)) return false;
      const got = new Map<string, number>();
      for (const [, count, word] of sum[2].matchAll(/(\d+) ([a-z]+)/g))
        got.set(word, Number(count));
      n.passed = got.get("passed") ?? 0;
      n.failed = got.get("failed") ?? 0;
      n.skipped = got.get("skipped") ?? 0;
      n.errors = (got.get("error") ?? 0) + (got.get("errors") ?? 0);
      const counted = ["passed", "failed", "skipped", "error", "errors", "xfailed", "xpassed"];
      total = counted.reduce((sumOf, w) => sumOf + (got.get(w) ?? 0), 0);
      tool.active = seen = true;
      pct = null;
      return false;
    },
    get meter() {
      return seen ? { label: "tests passed", done: n.passed, total } : undefined;
    },
    stats() {
      if (!seen) return [];
      const out = [{ label: "failed", value: String(n.failed) }];
      if (n.skipped > 0) out.push({ label: "skipped", value: String(n.skipped) });
      if (n.errors > 0) out.push({ label: "errors", value: String(n.errors) });
      if (pct !== null) out.push({ label: "progress", value: `${pct}%` });
      return out;
    },
  };
  return tool;
}

/** tsc and `npm run check`: `error TS` lines counted, and `Found N errors in ...` as the final word. */
function tsc(): CliReader {
  let counted = 0;
  let found: number | null = null;
  const tool: CliReader = {
    name: "tsc",
    cmd: /\btsc\b|\bnpm\s+run\s+check\b/,
    active: false,
    line(l) {
      const f = /^Found (\d+) errors? in /.exec(l);
      if (f) {
        found = Number(f[1]);
        tool.active = true;
        return false;
      }
      if (!/\berror TS\d+:/.test(l)) return false;
      counted++;
      tool.active = true;
      return true;
    },
    found(kind, n) {
      if (kind === "error") {
        found = n;
        tool.active = true;
      }
    },
    stats: () => [{ label: "TS errors", value: String(found ?? counted) }],
  };
  return tool;
}

/** biome: `Checked N files`, then `Found N errors.` and `Found N warnings.`. */
function biome(): CliReader {
  const got = new Map<string, string>();
  const tool: CliReader = {
    name: "biome",
    cmd: /\bbiome\b|\bnpm\s+run\s+lint\b/,
    active: false,
    line(l) {
      const c = CHECKED.exec(l);
      if (!c) return false;
      got.set("files", c[1]);
      tool.active = true;
      return true;
    },
    found(kind, n) {
      got.set(kind === "error" ? "errors" : "warnings", String(n));
      tool.active = true;
    },
    stats: () =>
      ["files", "errors", "warnings"].flatMap((k) =>
        got.has(k) ? [{ label: k, value: got.get(k) as string }] : [],
      ),
  };
  return tool;
}

/** ruff: `All checks passed!`, or the rule lines and `Found N errors.`. */
function ruff(): CliReader {
  let errors: number | null = null;
  const tool: CliReader = {
    name: "ruff",
    cmd: /\bruff\b/,
    active: false,
    line(l) {
      if (!RUFF_LINE.test(l)) return false;
      tool.active = true;
      if (/^All checks passed!$/.test(l)) errors = 0;
      else if (!l.startsWith("[*]")) errors = (errors ?? 0) + 1;
      return false;
    },
    found(kind, n) {
      tool.active = true;
      if (kind === "error") errors = n;
    },
    stats: () => (errors === null ? [] : [{ label: "ruff errors", value: String(errors) }]),
  };
  return tool;
}

/** eslint: `✖ N problems (E errors, W warnings)`. */
function eslint(): CliReader {
  let sum: RegExpExecArray | null = null;
  const tool: CliReader = {
    name: "eslint",
    cmd: /\beslint\b/,
    active: false,
    line(l) {
      const m = /^✖ \d+ problems? \((\d+) errors?, (\d+) warnings?\)/.exec(l);
      if (m) {
        sum = m;
        tool.active = true;
      }
      return false;
    },
    stats: () =>
      sum
        ? [
            { label: "errors", value: sum[1] },
            { label: "warnings", value: sum[2] },
          ]
        : [],
  };
  return tool;
}

/** vite build: `✓ N modules transformed.` and `✓ built in 3.41s`. */
function vite(): CliReader {
  let modules: string | null = null;
  const tool: CliReader = {
    name: "vite",
    cmd: /\bvite\b/,
    active: false,
    line(l) {
      const m = /^✓ (\d+) modules transformed\./.exec(l);
      if (m) modules = m[1];
      const built = /^✓ built in (\S+)$/.exec(l);
      if (built) tool.glance = `built in ${built[1]}`;
      if (!m && !built && !/^(?:transforming|rendering chunks|computing gzip)/.test(l))
        return false;
      tool.active = true;
      return true;
    },
    stats: () => (modules === null ? [] : [{ label: "modules", value: modules }]),
  };
  return tool;
}

function outputReader(command: string, fallback: boolean): OutputReader {
  const [nodeT, pytestT, tscT, biomeT, ruffT, eslintT, viteT] = [
    nodeTest(),
    pytest(),
    tsc(),
    biome(),
    ruff(),
    eslint(),
    vite(),
  ];
  const tools = [nodeT, pytestT, tscT, biomeT, ruffT, eslintT, viteT];
  // the tools the command names, in its order; a tool whose output shows up later joins after them
  const order: CliReader[] = tools
    .map((t) => ({ t, at: t.cmd.exec(command)?.index }))
    .filter((x): x is { t: CliReader; at: number } => x.at !== undefined)
    .sort((a, b) => a.at - b.at)
    .map((x) => x.t);
  for (const t of order) t.active = true;
  let pending = "";
  let lines = 0;
  let last = "";
  let stage = "";
  let linter: CliReader | undefined; // the linter whose output a bare `Found N errors.` follows

  function take(l: string): void {
    lines++;
    if (l.trim() !== "") last = l.trim();
    if (CHECKED.test(l)) linter = biomeT;
    else if (RUFF_LINE.test(l)) linter = ruffT;
    const f = FOUND.exec(l);
    if (f) {
      const target = linter ?? [ruffT, biomeT, tscT].find((t) => t.active);
      target?.found?.(f[2] as Kind, Number(f[1]));
    } else {
      for (const t of tools) if (t.line(l)) stage = l.trim();
    }
    for (const t of tools) if (t.active && !order.includes(t)) order.push(t);
  }

  return {
    feed(text) {
      const parts = (pending + text).split("\n");
      pending = parts.pop() ?? "";
      for (const raw of parts) take(clean(raw));
    },
    view() {
      const tail = clean(pending).trim();
      const latest = tail || last;
      if (order.length === 0) {
        if (!fallback) return null;
        const n = lines + (tail ? 1 : 0);
        const view: JobView = {
          stats: [{ label: "lines", value: String(n) }],
          glance: `lines ${n}`,
        };
        if (latest) view.stage = latest.slice(0, STAGE_MAX);
        return view;
      }
      const meter = order.find((t) => t.meter)?.meter;
      const all = order.flatMap((t) => t.stats().map((s) => ({ ...s, tool: t.name })));
      const stats = all
        .map(({ label, value, tool }) => ({
          label:
            all.filter((s) => s.label === label).length > 1 && !label.startsWith(tool)
              ? `${tool} ${label}`
              : label,
          value,
        }))
        .slice(0, STATS_MAX);
      const view: JobView = {};
      if (meter) view.meter = meter;
      if (stats.length) view.stats = stats;
      const glance = meter
        ? `${meter.label} ${meter.done}${meter.total === null ? "" : `/${meter.total}`}`
        : (order.find((t) => t.glance)?.glance ??
          (stats[0] ? `${stats[0].label} ${stats[0].value}` : undefined));
      if (glance) view.glance = glance;
      const shown = (stage || latest).slice(0, STAGE_MAX);
      if (shown) view.stage = shown;
      return view;
    },
  };
}

/** A reader for `command`: the known CLIs it recognises plus the fallback (`lines N`, last line). */
export function reader(command: string): OutputReader {
  return outputReader(command, true);
}

/** What a finished output says, or null when no known CLI is in it (no fallback for a finished one). */
export function viewOf(command: string, output: string): JobView | null {
  const r = outputReader(command, false);
  r.feed(output.endsWith("\n") ? output : `${output}\n`);
  return r.view();
}
