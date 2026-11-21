/**
 * The scorecard: how a project's features went, in numbers read from its event log (no
 * model, no cost): how often a human signed a gate the first time it was asked, what passed
 * on its own, fix rounds, failed checks, cost and time to deploy, the same by the week a
 * feature started (so the effect of a new rule or check shows), and how well the agents'
 * conversations kept their prompt cache.
 */

import { GATES } from "./checks.ts";
import { pyRound } from "./compat.ts";
import { Role } from "./domain.ts";
import type { Orchestrator } from "./orchestrator/service.ts";
import { type Feature, type Json, State } from "./orchestrator/state.ts";

const AUTHOR: Record<string, string> = { spec: "business-analyst", plan: "tech-lead" }; // whose work the gate judges
const WEEKS = 6; // how many of the latest weeks are listed

const fixed = (x: number, n: number): string => pyRound(x, n).toFixed(n);
/** `f"{x:.0%}"` */
const percent = (x: number): string => `${fixed(x * 100, 0)}%`;

/** Counter.most_common(): by count, ties in first-seen order. */
function mostCommon(c: Map<string, number>): [string, number][] {
  return [...c].sort((a, b) => b[1] - a[1]);
}

function count(c: Map<string, number>, key: string, n = 1): void {
  c.set(key, (c.get(key) ?? 0) + n);
}

/**
 * (what was judged, approved) for a human's first answer at each gate of the feature:
 * `spec · business-analyst`, `change · <the task's coder>`, `bugs`, `done`. An answer to
 * the same gate asked again (the rework after a reject) does not count.
 */
function firstAnswers(f: Feature): [string, boolean][] {
  const coder = new Map<string, string>();
  for (const p of [f.planned, f.plan]) {
    if (p) for (const t of p.tasks) coder.set(t.id, String(t.role));
  }
  const seen = new Set<string>();
  const out: [string, boolean][] = [];
  for (const d of f.decisions) {
    const key = JSON.stringify([d.gate, d.task_id]);
    if (d.by !== "human" || seen.has(key)) continue;
    seen.add(key);
    const task: string = d.task_id || "";
    const at = task.indexOf("-");
    const owner = at < 0 ? "" : task.slice(at + 1); // a fix task is `fix<round>-<role>`
    const who =
      AUTHOR[d.gate] ||
      coder.get(task) ||
      ((Object.values(Role) as string[]).includes(owner) ? owner : "");
    out.push([who ? `${d.gate} · ${who}` : d.gate, d.approved]);
  }
  return out;
}

function rate(ok: number, n: number): string {
  return `${ok}/${n} (${percent(ok / n)})`;
}

function took(seconds: number): string {
  return seconds < 7200 ? `${fixed(seconds / 60, 0)} min` : `${fixed(seconds / 3600, 1)} h`;
}

function k(tokens: number): string {
  if (tokens < 1e3) return fixed(tokens, 0);
  return tokens >= 1e6 ? `${fixed(tokens / 1e6, 1)}M` : `${fixed(tokens / 1e3, 0)}k`;
}

// Cache prices in units of an uncached input token (Anthropic's prompt caching pricing).
const WRITE_5M = 1.25;
const WRITE_1H = 2.0;
const READ = 0.1;

/**
 * The prompt cache across the feature agents' runs: how much input it served, which
 * resumed sessions found it expired (a run that writes back at least 80% of what its
 * session held), and whether an hour-long cache would have paid for itself here.
 */
function cache(features: Feature[]): string[] {
  const runs = features
    .flatMap((f) => f.runs)
    .filter((r) => r.usage && Object.keys(r.usage).length > 0);
  if (runs.length === 0) return [];
  const tot = new Map<string, number>();
  for (const r of runs)
    for (const [name, n] of Object.entries(r.usage)) count(tot, name, n as number);
  const t = (name: string): number => tot.get(name) ?? 0;
  const seen = t("input") + t("cache_read") + t("cache_write");
  if (!seen) return [];
  const write = t("cache_write");
  const hour = write ? ` (${percent(t("cache_write_1h") / write)} kept for an hour)` : "";
  const out = [
    `Prompt cache (${runs.length} agent runs): ${percent(t("cache_read") / seen)} of their input` +
      ` was read from it; ${k(t("cache_read"))} read, ${k(write)} written${hour},` +
      ` ${k(t("input"))} uncached`,
  ];
  let resumed = 0;
  let cold = 0;
  let rewritten = 0;
  let inHour = 0;
  for (const f of features) {
    const last = new Map<string, Json>();
    for (const r of f.runs) {
      const prev = last.get(r.role);
      last.set(r.role, r);
      const usage = (u: Json | undefined) => u && Object.keys(u).length > 0;
      if (!(r.resumed && prev && usage(prev.usage) && usage(r.usage))) continue;
      resumed += 1;
      const held: number = prev.usage.context;
      if (held && !(r.changed.length > 0) && r.usage.cache_write >= 0.8 * held) {
        cold += 1;
        rewritten += held;
        inHour += r.start - prev.at >= 300 && r.start - prev.at <= 3600 ? held : 0;
      }
    }
  }
  if (resumed) {
    out.push(
      `Resumed sessions: ${resumed}; ${cold} found their cache expired and wrote` +
        ` ${k(rewritten)} tokens to it again`,
    );
  }
  const changed = runs.filter((r) => r.resumed && r.changed.length > 0).length;
  if (changed) {
    out.push(`${changed} came back on another model or tool set, which no cache survives`);
  }
  const write5m = write - t("cache_write_1h");
  if (inHour && write5m) {
    // An hour-long cache: every write dearer, and those resumes read instead of rewrite.
    const net = inHour * (WRITE_5M - READ) - write5m * (WRITE_1H - WRITE_5M);
    const verdict = net > 0 ? "saved" : "cost";
    out.push(
      `\`/settings cache 1h\` would have ${verdict} about ${k(Math.abs(net))} input-token` +
        " equivalents on these features",
    );
  }
  return out;
}

const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const two = (n: number): string => String(n).padStart(2, "0");

/** `spans`: feature -> (its first event, its last), epoch seconds. */
export function scorecard(
  features: Feature[],
  spans: ReadonlyMap<string, [number, number]>,
): string {
  if (features.length === 0) return "stats: no feature yet";
  const deployed = features.filter((f) => f.state === State.DEPLOYED);
  const halted = features.filter((f) => f.state === State.HALTED).length;
  const out = [
    `stats: ${features.length} features: ${deployed.length} deployed, ${halted} halted,` +
      ` ${features.length - deployed.length - halted} open · $${fixed(sum(features.map((f) => f.cost_usd)), 2)}`,
  ];
  const asked = new Map<string, number>();
  const signed = new Map<string, number>();
  for (const f of features) {
    for (const [what, ok] of firstAnswers(f)) {
      count(asked, what);
      count(signed, what, ok ? 1 : 0);
    }
  }
  if (asked.size > 0) {
    out.push("Signed the first time a human was asked:");
    const gateIndex = (w: string) => (GATES as readonly string[]).indexOf(w.split(" ")[0]);
    const order = [...asked.keys()].sort(
      (a, b) => gateIndex(a) - gateIndex(b) || (a < b ? -1 : a > b ? 1 : 0),
    );
    for (const w of order) out.push(`- ${w}: ${rate(signed.get(w) ?? 0, asked.get(w) as number)}`);
  }
  const own = new Map<string, number>();
  for (const f of features) for (const d of f.decisions) if (d.by !== "human") count(own, d.by);
  if (own.size > 0) {
    const said = mostCommon(own)
      .map(([by, n]) => `${n} by ${by}`)
      .join(", ");
    out.push(`Gates that passed without a human: ${said}`);
  }
  // Everything spent, over the coders' changes that got through their gate (Macedo's cost
  // per accepted change): what a passed change costs, the reworks and reviews included.
  const changes = features
    .flatMap((f) => f.decisions)
    .filter((d) => d.gate === "change")
    .map((d) => d.approved as boolean);
  if (changes.some(Boolean)) {
    const ok = changes.filter(Boolean).length;
    const spent = sum(features.map((f) => f.cost_usd));
    out.push(
      `Cost per approved change: $${fixed(spent / ok, 2)}` +
        ` (${ok} approved, ${changes.length - ok} sent back)`,
    );
  }
  if (deployed.length > 0) {
    const span = (f: Feature) => {
      const [first, last] = spans.get(f.id) as [number, number];
      return last - first;
    };
    out.push(
      `A deployed feature: $${fixed(sum(deployed.map((f) => f.cost_usd)) / deployed.length, 2)},` +
        ` ${fixed(sum(deployed.map((f) => f.fix_round)) / deployed.length, 1)} fix rounds,` +
        ` ${took(median(deployed.map(span)))} from request to deploy (median)`,
    );
  }
  const failed = new Map<string, number>();
  for (const f of features) for (const name of f.check_failed) count(failed, name);
  if (failed.size > 0) {
    const said = mostCommon(failed)
      .map(([name, n]) => `${name} ${n}x`)
      .join(", ");
    out.push(`Checks that failed on a coder's change: ${said}`);
  }
  const weeks = new Map<string, Feature[]>();
  for (const f of features) {
    const day = new Date((spans.get(f.id) as [number, number])[0] * 1000);
    const monday = new Date(
      day.getFullYear(),
      day.getMonth(),
      day.getDate() - ((day.getDay() + 6) % 7),
    );
    const key = `${monday.getFullYear()}-${two(monday.getMonth() + 1)}-${two(monday.getDate())}`;
    weeks.set(key, [...(weeks.get(key) ?? []), f]);
  }
  if (weeks.size > 1) {
    out.push("By the week a feature started:");
    for (const monday of [...weeks.keys()].sort().slice(-WEEKS)) {
      const fs = weeks.get(monday) as Feature[];
      const answers = fs.flatMap(firstAnswers).map(([, ok]) => ok);
      const first =
        answers.length > 0
          ? `${percent(answers.filter(Boolean).length / answers.length)} signed first time`
          : "-";
      out.push(
        `- ${monday}: ${fs.length} started, ${fs.filter((f) => deployed.includes(f)).length} deployed,` +
          ` ${first}, $${fixed(sum(fs.map((f) => f.cost_usd)) / fs.length, 2)} each`,
      );
    }
  }
  out.push(...cache(features));
  return out.join("\n");
}

export function report(orch: Orchestrator): string {
  return scorecard(orch.features(), orch.spans());
}
