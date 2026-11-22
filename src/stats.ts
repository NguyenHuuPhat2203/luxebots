/**
 * The scorecard: how a project's features went, in numbers read from its event log (no
 * model, no cost): how often a human signed a gate the first time it was asked, what passed
 * on its own, fix rounds, failed checks, cost and time to deploy, the same by the week a
 * feature started (so the effect of a new rule or check shows), and how well the agents'
 * conversations kept their prompt cache.
 */

import { pyRound } from "./compat.ts";
import { Role, type Usage } from "./domain.ts";
import { GATES } from "./flow.ts";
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

/** A run's token counts (`{}` for one that reported none). */
const usageOf = (run: Json): Partial<Usage> => run.usage ?? {};
const counted = (run: Json): boolean => Object.keys(usageOf(run)).length > 0;

// Cache prices in units of an uncached input token (Anthropic's prompt caching pricing).
const WRITE_5M = 1.25;
const WRITE_1H = 2.0;
const READ = 0.1;

/**
 * The prompt cache across the feature agents' runs: how much input it served, which
 * resumed sessions found it expired (a run that writes back at least 80% of what its
 * session held), and whether an hour-long cache would have paid for itself here.
 */
function cacheNumbers(features: Feature[]): Record<string, number> {
  const runs = features.flatMap((f) => f.runs).filter(counted);
  if (runs.length === 0) return {};
  const tot = new Map<string, number>();
  for (const r of runs) for (const [name, n] of Object.entries(usageOf(r))) count(tot, name, n);
  const t = (name: string): number => tot.get(name) ?? 0;
  const seen = t("input") + t("cache_read") + t("cache_write");
  if (!seen) return {};
  const write = t("cache_write");
  let resumed = 0;
  let cold = 0;
  let rewritten = 0;
  let inHour = 0;
  for (const f of features) {
    const last = new Map<string, Json>();
    for (const r of f.runs) {
      const prev = last.get(r.role);
      last.set(r.role, r);
      if (!(r.resumed && prev && counted(prev) && counted(r))) continue;
      resumed += 1;
      const held = usageOf(prev).context ?? 0;
      if (held && !(r.changed.length > 0) && (usageOf(r).cache_write ?? 0) >= 0.8 * held) {
        cold += 1;
        rewritten += held;
        inHour += r.start - prev.at >= 300 && r.start - prev.at <= 3600 ? held : 0;
      }
    }
  }
  const out: Record<string, number> = {
    runs: runs.length,
    input: t("input"),
    cache_read: t("cache_read"),
    cache_write: write,
    cache_write_1h: t("cache_write_1h"),
    resumed,
    expired: cold,
    rewritten,
    changed: runs.filter((r) => r.resumed && r.changed.length > 0).length,
  };
  const write5m = write - t("cache_write_1h");
  if (inHour && write5m) {
    // An hour-long cache: every write dearer, and those resumes read instead of rewrite.
    out.hour_net = inHour * (WRITE_5M - READ) - write5m * (WRITE_1H - WRITE_5M);
  }
  return out;
}

function cacheLines(c: Record<string, number>): string[] {
  if (!c.runs) return [];
  const seen = c.input + c.cache_read + c.cache_write;
  const hour = c.cache_write
    ? ` (${percent(c.cache_write_1h / c.cache_write)} kept for an hour)`
    : "";
  const out = [
    `Prompt cache (${c.runs} agent runs): ${percent(c.cache_read / seen)} of their input` +
      ` was read from it; ${k(c.cache_read)} read, ${k(c.cache_write)} written${hour},` +
      ` ${k(c.input)} uncached`,
  ];
  if (c.resumed) {
    out.push(
      `Resumed sessions: ${c.resumed}; ${c.expired} found their cache expired and wrote` +
        ` ${k(c.rewritten)} tokens to it again`,
    );
  }
  if (c.changed) {
    out.push(`${c.changed} came back on another model or tool set, which no cache survives`);
  }
  if (c.hour_net !== undefined) {
    const verdict = c.hour_net > 0 ? "saved" : "cost";
    out.push(
      `\`/settings cache 1h\` would have ${verdict} about ${k(Math.abs(c.hour_net))} input-token` +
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

export interface Scorecard {
  features: number;
  deployed: number;
  halted: number;
  open: number;
  cost_usd: number;
  first_answers: { who: string; gate: string; signed: number; asked: number }[];
  without_human: { by: string; count: number }[];
  cost_per_change: number | null;
  changes_approved: number; // approved / sent back change gates, behind cost_per_change
  changes_sent_back: number;
  deployed_means: { cost_usd: number; fix_rounds: number; median_hours: number } | null;
  failed_checks: { name: string; count: number }[];
  weeks: {
    week: string;
    started: number;
    deployed: number;
    signed_first_pct: number | null;
    avg_cost_usd: number;
  }[];
  /** Empty without usage. Keys: runs, input, cache_read, cache_write, cache_write_1h, resumed, expired, rewritten, changed, hour_net (only when an hour cache is judged; negative = it would cost). */
  cache: Record<string, number>;
}

/** `spans`: feature -> (its first event, its last), epoch seconds. */
export function compute(
  features: Feature[],
  spans: ReadonlyMap<string, [number, number]>,
): Scorecard | null {
  if (features.length === 0) return null;
  const deployed = features.filter((f) => f.state === State.DEPLOYED);
  const halted = features.filter((f) => f.state === State.HALTED).length;
  const spent = sum(features.map((f) => f.cost_usd));
  const asked = new Map<string, number>();
  const signed = new Map<string, number>();
  for (const f of features) {
    for (const [what, ok] of firstAnswers(f)) {
      count(asked, what);
      count(signed, what, ok ? 1 : 0);
    }
  }
  const gateIndex = (w: string) => (GATES as readonly string[]).indexOf(w.split(" ")[0]);
  const first_answers = [...asked.keys()]
    .sort((a, b) => gateIndex(a) - gateIndex(b) || (a < b ? -1 : a > b ? 1 : 0))
    .map((w) => ({
      who: w.includes(" · ") ? w.slice(w.indexOf(" · ") + 3) : "",
      gate: w.split(" ")[0],
      signed: signed.get(w) ?? 0,
      asked: asked.get(w) as number,
    }));
  const own = new Map<string, number>();
  for (const f of features) for (const d of f.decisions) if (d.by !== "human") count(own, d.by);
  // Everything spent, over the coders' changes that got through their gate (Macedo's cost
  // per accepted change): what a passed change costs, the reworks and reviews included.
  const changes = features
    .flatMap((f) => f.decisions)
    .filter((d) => d.gate === "change")
    .map((d) => d.approved as boolean);
  const ok = changes.filter(Boolean).length;
  let deployed_means: Scorecard["deployed_means"] = null;
  if (deployed.length > 0) {
    const span = (f: Feature) => {
      const [first, last] = spans.get(f.id) as [number, number];
      return last - first;
    };
    deployed_means = {
      cost_usd: sum(deployed.map((f) => f.cost_usd)) / deployed.length,
      fix_rounds: sum(deployed.map((f) => f.fix_round)) / deployed.length,
      median_hours: median(deployed.map(span)) / 3600,
    };
  }
  const failed = new Map<string, number>();
  for (const f of features) for (const name of f.check_failed) count(failed, name);
  const byWeek = new Map<string, Feature[]>();
  for (const f of features) {
    const day = new Date((spans.get(f.id) as [number, number])[0] * 1000);
    const monday = new Date(
      day.getFullYear(),
      day.getMonth(),
      day.getDate() - ((day.getDay() + 6) % 7),
    );
    const key = `${monday.getFullYear()}-${two(monday.getMonth() + 1)}-${two(monday.getDate())}`;
    byWeek.set(key, [...(byWeek.get(key) ?? []), f]);
  }
  const weeks: Scorecard["weeks"] = [];
  if (byWeek.size > 1) {
    for (const monday of [...byWeek.keys()].sort().slice(-WEEKS)) {
      const fs = byWeek.get(monday) as Feature[];
      const answers = fs.flatMap(firstAnswers).map(([, a]) => a);
      weeks.push({
        week: monday,
        started: fs.length,
        deployed: fs.filter((f) => deployed.includes(f)).length,
        signed_first_pct:
          answers.length > 0 ? (answers.filter(Boolean).length / answers.length) * 100 : null,
        avg_cost_usd: sum(fs.map((f) => f.cost_usd)) / fs.length,
      });
    }
  }
  return {
    features: features.length,
    deployed: deployed.length,
    halted,
    open: features.length - deployed.length - halted,
    cost_usd: spent,
    first_answers,
    without_human: mostCommon(own).map(([by, n]) => ({ by, count: n })),
    cost_per_change: ok > 0 ? spent / ok : null,
    changes_approved: ok,
    changes_sent_back: changes.length - ok,
    deployed_means,
    failed_checks: mostCommon(failed).map(([name, n]) => ({ name, count: n })),
    weeks,
    cache: cacheNumbers(features),
  };
}

/** The `/stats` text, from the numbers of `compute`. */
export function render(c: Scorecard | null): string {
  if (!c) return "stats: no feature yet";
  const out = [
    `stats: ${c.features} features: ${c.deployed} deployed, ${c.halted} halted,` +
      ` ${c.open} open · $${fixed(c.cost_usd, 2)}`,
  ];
  if (c.first_answers.length > 0) {
    out.push("Signed the first time a human was asked:");
    for (const a of c.first_answers) {
      const what = a.who ? `${a.gate} · ${a.who}` : a.gate;
      out.push(`- ${what}: ${rate(a.signed, a.asked)}`);
    }
  }
  if (c.without_human.length > 0) {
    const said = c.without_human.map((w) => `${w.count} by ${w.by}`).join(", ");
    out.push(`Gates that passed without a human: ${said}`);
  }
  if (c.cost_per_change !== null) {
    out.push(
      `Cost per approved change: $${fixed(c.cost_per_change, 2)}` +
        ` (${c.changes_approved} approved, ${c.changes_sent_back} sent back)`,
    );
  }
  const d = c.deployed_means;
  if (d) {
    out.push(
      `A deployed feature: $${fixed(d.cost_usd, 2)},` +
        ` ${fixed(d.fix_rounds, 1)} fix rounds,` +
        ` ${took(Math.round(d.median_hours * 7200) / 2)} from request to deploy (median)`,
    );
  }
  if (c.failed_checks.length > 0) {
    const said = c.failed_checks.map((f) => `${f.name} ${f.count}x`).join(", ");
    out.push(`Checks that failed on a coder's change: ${said}`);
  }
  if (c.weeks.length > 0) {
    out.push("By the week a feature started:");
    for (const w of c.weeks) {
      const first =
        w.signed_first_pct !== null ? `${fixed(w.signed_first_pct, 0)}% signed first time` : "-";
      out.push(
        `- ${w.week}: ${w.started} started, ${w.deployed} deployed,` +
          ` ${first}, $${fixed(w.avg_cost_usd, 2)} each`,
      );
    }
  }
  out.push(...cacheLines(c.cache));
  return out.join("\n");
}

export function scorecard(
  features: Feature[],
  spans: ReadonlyMap<string, [number, number]>,
): string {
  return render(compute(features, spans));
}

export function card(orch: Orchestrator): Scorecard | null {
  return compute(orch.features(), orch.spans());
}

export function report(orch: Orchestrator): string {
  return scorecard(orch.features(), orch.spans());
}
