import type { JobView } from "../core/wire.ts";

interface Stat {
  readonly label: string;
  readonly value: string;
}
type Meter = NonNullable<JobView["meter"]>;
type Kind = "error" | "warning";

export interface OutputReader {
  feed(text: string): void;
  view(): JobView | null;
}

interface CliReader {
  readonly name: string;
  readonly command: RegExp;
  isActive: boolean;
  line(line: string): boolean;
  found?(kind: Kind, count: number): void;
  readonly meter?: Meter;
  stats(): Stat[];
  readonly glance?: string;
}

const MAX_STAGE_CHARS = 200;
const MAX_STATS = 6;
const ESC: string = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const FOUND = /^Found (\d+) (error|warning)s?\.$/;
const CHECKED = /^Checked (\d+) files? in /;
const RUFF_LINE = /^\S+:\d+:\d+: [A-Z]+\d+ |^All checks passed!$|^\[\*\] \d+ fixable/;

function asShown(raw: string): string {
  const plain = raw.replace(ANSI, "").replace(/\r+$/, "");
  return plain.slice(plain.lastIndexOf("\r") + 1);
}

const NODE_SUMMARY = /^ℹ (tests|pass|fail|skipped) (\d+)$/;
const NODE_TIME = / \(\d+(?:\.\d+)?ms\)/;

class NodeTestReader implements CliReader {
  readonly name: string = "node";
  readonly command: RegExp = /\bnode\b.*--test\b|\bnpm\s+(?:run\s+)?test\b|\bnpm\s+t\b/;
  isActive = false;
  private passed = 0;
  private failed = 0;
  private skipped = 0;
  private total: number | null = null;
  private hasResults = false;
  private isOver = false;
  private readonly suites: string[] = [];

  line(line: string): boolean {
    const summary = NODE_SUMMARY.exec(line);
    if (summary) {
      this.summarize(summary[1], Number(summary[2]));
      return false;
    }
    if (/^✖ failing tests:/.test(line)) {
      this.isOver = true;
      return false;
    }
    const marked = /^(\s*)([▶✔✖﹣]) (.+)$/.exec(line);
    if (!marked || this.isOver) return false;
    const [, indent, mark, rest] = marked;
    return this.result(indent, mark, rest);
  }

  private summarize(key: string, count: number): void {
    if (key === "tests") this.total = count;
    else if (key === "pass") this.passed = count;
    else if (key === "fail") this.failed = count;
    else this.skipped = count;
    this.isActive = true;
    this.hasResults = true;
    this.isOver = true;
  }

  private result(indent: string, mark: string, rest: string): boolean {
    if (mark !== "﹣" && mark !== "▶" && !NODE_TIME.test(rest)) return false;
    const name = rest.replace(/ \(\d+(?:\.\d+)?ms\).*$/, "").replace(/ # (?:SKIP|TODO).*$/, "");
    if (mark === "▶") {
      this.suites.push(indent + name);
      return false;
    }
    const openSuite = this.suites.lastIndexOf(indent + name);
    if (openSuite >= 0) {
      this.suites.length = openSuite;
      return false;
    }
    this.isActive = true;
    this.hasResults = true;
    if (mark === "✔") this.passed++;
    else if (mark === "✖") this.failed++;
    else this.skipped++;
    return true;
  }

  get meter(): Meter | undefined {
    return this.hasResults
      ? { label: "tests passed", done: this.passed, total: this.total }
      : undefined;
  }

  stats(): Stat[] {
    if (!this.hasResults) return [];
    const stats: Stat[] = [{ label: "fail", value: String(this.failed) }];
    if (this.skipped > 0) stats.push({ label: "skipped", value: String(this.skipped) });
    return stats;
  }
}

type PytestCount = "passed" | "failed" | "skipped" | "errors";

const PYTEST_OUTCOMES: Record<string, PytestCount> = {
  PASSED: "passed",
  ".": "passed",
  FAILED: "failed",
  F: "failed",
  ERROR: "errors",
  E: "errors",
  SKIPPED: "skipped",
  s: "skipped",
};
const PYTEST_VERBOSE = /^\S+::.+?\s+(PASSED|FAILED|SKIPPED|ERROR)\b/;
const PYTEST_DOTS = /^\S+\.py\s+([.FEsxX]+)\s*(?:\[\s*\d+%\]\s*)?$/;
const PYTEST_SUMMARY = /^(=*) ?(\d+ [a-z]+(?:, \d+ [a-z]+)*) in \d+(?:\.\d+)?s\b/;
const PYTEST_TOTAL_WORDS: readonly string[] = [
  "passed",
  "failed",
  "skipped",
  "error",
  "errors",
  "xfailed",
  "xpassed",
];

function outcomesOf(line: string): string[] | null {
  const verbose = PYTEST_VERBOSE.exec(line);
  if (verbose) return [verbose[1]];
  const dots = PYTEST_DOTS.exec(line);
  return dots ? [...dots[1]] : null;
}

class PytestReader implements CliReader {
  readonly name: string = "pytest";
  readonly command: RegExp = /\bpytest\b/;
  isActive = false;
  private readonly counts: Record<PytestCount, number> = {
    passed: 0,
    failed: 0,
    skipped: 0,
    errors: 0,
  };
  private total: number | null = null;
  private percent: number | null = null;
  private hasResults = false;

  line(line: string): boolean {
    if (/^=+ test session starts =+$/.test(line)) {
      this.isActive = true;
      return false;
    }
    const outcomes = outcomesOf(line);
    if (outcomes === null) {
      this.summarize(line);
      return false;
    }
    this.count(line, outcomes);
    return true;
  }

  private count(line: string, outcomes: string[]): void {
    this.isActive = true;
    this.hasResults = true;
    const percent = /\[\s*(\d+)%\]\s*$/.exec(line);
    if (percent) this.percent = Number(percent[1]);
    for (const outcome of outcomes) {
      const count = PYTEST_OUTCOMES[outcome];
      if (count) this.counts[count]++;
    }
  }

  private summarize(line: string): void {
    const summary = PYTEST_SUMMARY.exec(line);
    if (!summary || !(summary[1] || this.isActive)) return;
    const found = new Map<string, number>();
    for (const [, count, word] of summary[2].matchAll(/(\d+) ([a-z]+)/g))
      found.set(word, Number(count));
    this.counts.passed = found.get("passed") ?? 0;
    this.counts.failed = found.get("failed") ?? 0;
    this.counts.skipped = found.get("skipped") ?? 0;
    this.counts.errors = (found.get("error") ?? 0) + (found.get("errors") ?? 0);
    this.total = PYTEST_TOTAL_WORDS.reduce((total, word) => total + (found.get(word) ?? 0), 0);
    this.isActive = true;
    this.hasResults = true;
    this.percent = null;
  }

  get meter(): Meter | undefined {
    return this.hasResults
      ? { label: "tests passed", done: this.counts.passed, total: this.total }
      : undefined;
  }

  stats(): Stat[] {
    if (!this.hasResults) return [];
    const { failed, skipped, errors } = this.counts;
    const stats: Stat[] = [{ label: "failed", value: String(failed) }];
    if (skipped > 0) stats.push({ label: "skipped", value: String(skipped) });
    if (errors > 0) stats.push({ label: "errors", value: String(errors) });
    if (this.percent !== null) stats.push({ label: "progress", value: `${this.percent}%` });
    return stats;
  }
}

class TscReader implements CliReader {
  readonly name: string = "tsc";
  readonly command: RegExp = /\btsc\b|\bnpm\s+run\s+check\b/;
  isActive = false;
  private counted = 0;
  private reported: number | null = null;

  line(line: string): boolean {
    const summary = /^Found (\d+) errors? in /.exec(line);
    if (summary) {
      this.reported = Number(summary[1]);
      this.isActive = true;
      return false;
    }
    if (!/\berror TS\d+:/.test(line)) return false;
    this.counted++;
    this.isActive = true;
    return true;
  }

  found(kind: Kind, count: number): void {
    if (kind !== "error") return;
    this.reported = count;
    this.isActive = true;
  }

  stats(): Stat[] {
    return [{ label: "TS errors", value: String(this.reported ?? this.counted) }];
  }
}

class BiomeReader implements CliReader {
  readonly name: string = "biome";
  readonly command: RegExp = /\bbiome\b|\bnpm\s+run\s+lint\b/;
  isActive = false;
  private readonly counts: Map<string, string> = new Map();

  line(line: string): boolean {
    const checked = CHECKED.exec(line);
    if (!checked) return false;
    this.counts.set("files", checked[1]);
    this.isActive = true;
    return true;
  }

  found(kind: Kind, count: number): void {
    this.counts.set(kind === "error" ? "errors" : "warnings", String(count));
    this.isActive = true;
  }

  stats(): Stat[] {
    return ["files", "errors", "warnings"].flatMap((label) => {
      const value = this.counts.get(label);
      return value === undefined ? [] : [{ label, value }];
    });
  }
}

class RuffReader implements CliReader {
  readonly name: string = "ruff";
  readonly command: RegExp = /\bruff\b/;
  isActive = false;
  private errors: number | null = null;

  line(line: string): boolean {
    if (!RUFF_LINE.test(line)) return false;
    this.isActive = true;
    if (/^All checks passed!$/.test(line)) this.errors = 0;
    else if (!line.startsWith("[*]")) this.errors = (this.errors ?? 0) + 1;
    return false;
  }

  found(kind: Kind, count: number): void {
    this.isActive = true;
    if (kind === "error") this.errors = count;
  }

  stats(): Stat[] {
    return this.errors === null ? [] : [{ label: "ruff errors", value: String(this.errors) }];
  }
}

class EslintReader implements CliReader {
  readonly name: string = "eslint";
  readonly command: RegExp = /\beslint\b/;
  isActive = false;
  private summary: RegExpExecArray | null = null;

  line(line: string): boolean {
    const summary = /^✖ \d+ problems? \((\d+) errors?, (\d+) warnings?\)/.exec(line);
    if (summary) {
      this.summary = summary;
      this.isActive = true;
    }
    return false;
  }

  stats(): Stat[] {
    if (!this.summary) return [];
    return [
      { label: "errors", value: this.summary[1] },
      { label: "warnings", value: this.summary[2] },
    ];
  }
}

class ViteReader implements CliReader {
  readonly name: string = "vite";
  readonly command: RegExp = /\bvite\b/;
  isActive = false;
  glance: string | undefined;
  private modules: string | null = null;

  line(line: string): boolean {
    const transformed = /^✓ (\d+) modules transformed\./.exec(line);
    if (transformed) this.modules = transformed[1];
    const built = /^✓ built in (\S+)$/.exec(line);
    if (built) this.glance = `built in ${built[1]}`;
    const isProgress = /^(?:transforming|rendering chunks|computing gzip)/.test(line);
    if (!transformed && !built && !isProgress) return false;
    this.isActive = true;
    return true;
  }

  stats(): Stat[] {
    return this.modules === null ? [] : [{ label: "modules", value: this.modules }];
  }
}

function namedIn(command: string, tools: CliReader[]): CliReader[] {
  return tools
    .flatMap((tool) => {
      const position = tool.command.exec(command)?.index;
      return position === undefined ? [] : [{ tool, position }];
    })
    .sort((first, second) => first.position - second.position)
    .map(({ tool }) => tool);
}

function labelledStats(tools: CliReader[]): Stat[] {
  const all = tools.flatMap((tool) => tool.stats().map((stat) => ({ ...stat, tool: tool.name })));
  return all
    .map(({ label, value, tool }) => {
      const isShared = all.filter((stat) => stat.label === label).length > 1;
      return { label: isShared && !label.startsWith(tool) ? `${tool} ${label}` : label, value };
    })
    .slice(0, MAX_STATS);
}

function glanceOf(meter: Meter | undefined, tools: CliReader[], stats: Stat[]): string | undefined {
  if (meter) {
    const total = meter.total === null ? "" : `/${meter.total}`;
    return `${meter.label} ${meter.done}${total}`;
  }
  const own = tools.find((tool) => tool.glance)?.glance;
  return own ?? (stats[0] ? `${stats[0].label} ${stats[0].value}` : undefined);
}

class CommandOutput implements OutputReader {
  private readonly hasFallback: boolean;
  private readonly tscReader: TscReader = new TscReader();
  private readonly biomeReader: BiomeReader = new BiomeReader();
  private readonly ruffReader: RuffReader = new RuffReader();
  private readonly tools: CliReader[];
  private readonly shown: CliReader[];
  private pending = "";
  private lineCount = 0;
  private lastLine = "";
  private stage = "";
  private linter: CliReader | undefined;

  constructor(command: string, { hasFallback }: { hasFallback: boolean }) {
    this.hasFallback = hasFallback;
    this.tools = [
      new NodeTestReader(),
      new PytestReader(),
      this.tscReader,
      this.biomeReader,
      this.ruffReader,
      new EslintReader(),
      new ViteReader(),
    ];
    this.shown = namedIn(command, this.tools);
    for (const tool of this.shown) tool.isActive = true;
  }

  feed(text: string): void {
    const parts = (this.pending + text).split("\n");
    this.pending = parts.pop() ?? "";
    for (const raw of parts) this.take(asShown(raw));
  }

  private take(line: string): void {
    this.lineCount++;
    if (line.trim() !== "") this.lastLine = line.trim();
    if (CHECKED.test(line)) this.linter = this.biomeReader;
    else if (RUFF_LINE.test(line)) this.linter = this.ruffReader;
    const found = FOUND.exec(line);
    if (found) this.tellFound(found[2] as Kind, Number(found[1]));
    else for (const tool of this.tools) if (tool.line(line)) this.stage = line.trim();
    for (const tool of this.tools)
      if (tool.isActive && !this.shown.includes(tool)) this.shown.push(tool);
  }

  private tellFound(kind: Kind, count: number): void {
    const active = [this.ruffReader, this.biomeReader, this.tscReader].find(
      (tool) => tool.isActive,
    );
    (this.linter ?? active)?.found?.(kind, count);
  }

  view(): JobView | null {
    const tail = asShown(this.pending).trim();
    const latest = tail || this.lastLine;
    if (this.shown.length > 0) return this.toolsView(latest);
    if (!this.hasFallback) return null;
    const count = this.lineCount + (tail ? 1 : 0);
    const view: JobView = {
      stats: [{ label: "lines", value: String(count) }],
      glance: `lines ${count}`,
    };
    if (latest) view.stage = latest.slice(0, MAX_STAGE_CHARS);
    return view;
  }

  private toolsView(latest: string): JobView {
    const meter = this.shown.find((tool) => tool.meter)?.meter;
    const stats = labelledStats(this.shown);
    const view: JobView = {};
    if (meter) view.meter = meter;
    if (stats.length) view.stats = stats;
    const glance = glanceOf(meter, this.shown, stats);
    if (glance) view.glance = glance;
    const stage = (this.stage || latest).slice(0, MAX_STAGE_CHARS);
    if (stage) view.stage = stage;
    return view;
  }
}

export function reader(command: string): OutputReader {
  return new CommandOutput(command, { hasFallback: true });
}

export function viewOf(command: string, output: string): JobView | null {
  const finished = new CommandOutput(command, { hasFallback: false });
  finished.feed(output.endsWith("\n") ? output : `${output}\n`);
  return finished.view();
}
