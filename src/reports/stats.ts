/**
 * The scorecard: how a project's features went, in numbers read from its event log (no
 * model, no cost): how often a human signed a gate the first time it was asked, what passed
 * on its own, fix rounds, failed checks, cost and time to deploy, the same by the week a
 * feature started (so the effect of a new rule or check shows), and how well the agents'
 * conversations kept their prompt cache.
 */

import type { Changes, ChatChange } from "../chat/changes.ts";
import type { Usage } from "../core/domain.ts";
import { GATES } from "../core/flow.ts";
import type { CacheNumbers, ChangeNumbers, Scorecard } from "../core/wire.ts";
import type { Orchestrator } from "../orchestrator/orchestrator.ts";
import { By, type Feature, isOpen, type Run, State } from "../orchestrator/state.ts";
import { byCodePoint, fixed, isoDate } from "../std/compat.ts";

const AUTHOR: Record<string, string> = { spec: "business-analyst", plan: "tech-lead" }; // whose work the gate judges
const WEEKS = 6; // how many of the latest weeks are listed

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
 * What a human answered the first time at each gate of the feature: the gate, whose work it
 * judged (`business-analyst` for spec, `tech-lead` for plan, the task's coder for change,
 * else none) and whether it signed. An answer to the same gate asked again (the rework
 * after a reject) does not count.
 */
interface FirstAnswer {
  gate: string;
  who: string;
  approved: boolean;
}

function firstAnswers(f: Feature): FirstAnswer[] {
  const seen = new Set<string>();
  const out: FirstAnswer[] = [];
  for (const d of f.decisions) {
    const key = JSON.stringify([d.gate, d.task_id]);
    if (d.by !== By.HUMAN || seen.has(key)) continue;
    seen.add(key);
    out.push({ gate: d.gate, who: AUTHOR[d.gate] || d.role || "", approved: d.approved });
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
const usageOf = (run: Run): Partial<Usage> => run.usage ?? {};
const counted = (run: Run): boolean => Object.keys(usageOf(run)).length > 0;

// Cache prices in units of an uncached input token (Anthropic's prompt caching pricing).
const WRITE_5M = 1.25;
const WRITE_1H = 2.0;
const READ = 0.1;

/**
 * The prompt cache across the feature agents' runs: how much input it served, which
 * resumed sessions found it expired (a run that writes back at least 80% of what its
 * session held), and whether an hour-long cache would have paid for itself here.
 */
function cacheNumbers(features: Feature[]): CacheNumbers | null {
  const runs = features.flatMap((f) => f.runs).filter(counted);
  if (runs.length === 0) return null;
  const tot = new Map<string, number>();
  for (const r of runs) for (const [name, n] of Object.entries(usageOf(r))) count(tot, name, n);
  const t = (name: string): number => tot.get(name) ?? 0;
  const seen = t("input") + t("cache_read") + t("cache_write");
  if (!seen) return null;
  const write = t("cache_write");
  let resumed = 0;
  let cold = 0;
  let rewritten = 0;
  let inHour = 0;
  for (const f of features) {
    const last = new Map<string, Run>();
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
  const out: CacheNumbers = {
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

function cacheLines(c: CacheNumbers | null): string[] {
  if (c === null) return [];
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

/** `spans`: feature -> (its first event, its last), epoch seconds. */
type Spans = ReadonlyMap<string, [number, number]>;

function deployedMeans(deployed: Feature[], spans: Spans): Scorecard["deployed_means"] {
  if (deployed.length === 0) return null;
  const span = (f: Feature): number => {
    const [first, last] = spans.get(f.id) ?? [0, 0];
    return last - first;
  };
  return {
    cost_usd: sum(deployed.map((f) => f.cost_usd)) / deployed.length,
    fix_rounds: sum(deployed.map((f) => f.fix_round)) / deployed.length,
    median_s: median(deployed.map(span)),
  };
}

/** The latest weeks, by the Monday a feature started; none while all began in one week. */
function byWeek(features: Feature[], spans: Spans, deployed: Feature[]): Scorecard["weeks"] {
  const weeks = new Map<string, Feature[]>();
  for (const f of features) {
    const key = mondayOf((spans.get(f.id) ?? [0, 0])[0]);
    weeks.set(key, [...(weeks.get(key) ?? []), f]);
  }
  if (weeks.size <= 1) return [];
  return [...weeks.keys()]
    .sort()
    .slice(-WEEKS)
    .map((monday) => {
      const fs = weeks.get(monday) ?? [];
      const answers = fs.flatMap(firstAnswers).map((a) => a.approved);
      return {
        week: monday,
        started: fs.length,
        deployed: fs.filter((f) => deployed.includes(f)).length,
        signed_first_pct:
          answers.length > 0 ? (answers.filter(Boolean).length / answers.length) * 100 : null,
        avg_cost_usd: sum(fs.map((f) => f.cost_usd)) / fs.length,
      };
    });
}

/** The Monday of the week `seconds` (epoch) falls in, as a date. */
function mondayOf(seconds: number): string {
  const day = new Date(seconds * 1000);
  return isoDate(
    new Date(day.getFullYear(), day.getMonth(), day.getDate() - ((day.getDay() + 6) % 7)),
  );
}

/**
 * What the chat's developer left in the repo as changes (`changes.ts`): who closed them,
 * which checks failed on them, and what an approved one cost (everything the changes cost, the
 * sent-back ones included, over those that got through). Null without a change.
 */
function changeNumbers(made: readonly ChatChange[]): ChangeNumbers | null {
  if (made.length === 0) return null;
  const passed = (c: ChatChange): boolean => c.state === "approved" || c.state === "auto";
  const per = (cs: readonly ChatChange[]): number | null => {
    const ok = cs.filter(passed).length;
    return ok > 0 ? sum(cs.map((c) => c.cost_usd)) / ok : null;
  };
  const failed = new Map<string, number>();
  for (const c of made) {
    for (const round of c.rounds) {
      for (const r of round.results) if (r.ok === false) count(failed, r.name);
    }
  }
  const weeks = new Map<string, ChatChange[]>();
  for (const c of made) {
    const key = mondayOf(c.opened_at);
    weeks.set(key, [...(weeks.get(key) ?? []), c]);
  }
  return {
    total: made.length,
    open: made.filter((c) => c.state === "open").length,
    by_checks: made.filter((c) => c.state === "auto").length,
    by_human: made.filter((c) => c.state === "approved").length,
    sent_back: made.filter((c) => c.state === "rejected").length,
    cost_usd: sum(made.map((c) => c.cost_usd)),
    cost_per_approved: per(made),
    failed_checks: mostCommon(failed).map(([name, n]) => ({ name, count: n })),
    weeks:
      weeks.size <= 1
        ? []
        : [...weeks.keys()]
            .sort()
            .slice(-WEEKS)
            .map((week) => {
              const cs = weeks.get(week) ?? [];
              return {
                week,
                changes: cs.length,
                approved: cs.filter(passed).length,
                sent_back: cs.filter((c) => c.state === "rejected").length,
                cost_per_approved: per(cs),
              };
            }),
  };
}

function changeLines(c: ChangeNumbers | null): string[] {
  if (c === null) return [];
  const approved = c.by_checks + c.by_human;
  const closed = approved + c.sent_back;
  const out = [
    `Changes: ${c.total}: ${c.by_checks} approved by the checks, ${c.by_human} by a human,` +
      ` ${c.sent_back} sent back, ${c.open} open · $${fixed(c.cost_usd, 2)}`,
  ];
  if (closed > 0) out.push(`Approved the first time: ${rate(approved, closed)}`);
  if (c.cost_per_approved !== null) {
    out.push(`Cost per approved change: $${fixed(c.cost_per_approved, 2)}`);
  }
  if (c.failed_checks.length > 0) {
    const said = c.failed_checks.map((f) => `${f.name} ${f.count}x`).join(", ");
    out.push(`Checks that failed on a change: ${said}`);
  }
  if (c.weeks.length > 0) {
    out.push("Changes by the week they were made:");
    for (const w of c.weeks) {
      const each = w.cost_per_approved !== null ? `$${fixed(w.cost_per_approved, 2)}` : "-";
      out.push(
        `- ${w.week}: ${w.changes} made, ${w.approved} approved, ${w.sent_back} sent back,` +
          ` ${each} per approved`,
      );
    }
  }
  return out;
}

export function compute(
  features: Feature[],
  spans: Spans,
  made: readonly ChatChange[] = [],
): Scorecard | null {
  if (features.length === 0 && made.length === 0) return null;
  const deployed = features.filter((f) => f.state === State.DEPLOYED);
  const halted = features.filter((f) => f.state === State.HALTED).length;
  const spent = sum(features.map((f) => f.cost_usd));
  const asked = new Map<string, number>();
  const signed = new Map<string, number>();
  const answered = new Map<string, { gate: string; who: string }>();
  for (const f of features) {
    for (const a of firstAnswers(f)) {
      const key = JSON.stringify([a.gate, a.who]);
      answered.set(key, a);
      count(asked, key);
      count(signed, key, a.approved ? 1 : 0);
    }
  }
  const order: readonly string[] = GATES;
  const gateIndex = (gate: string) => order.indexOf(gate);
  const first_answers = [...answered]
    .sort(
      ([, a], [, b]) =>
        gateIndex(a.gate) - gateIndex(b.gate) ||
        byCodePoint(a.gate, b.gate) ||
        byCodePoint(a.who, b.who),
    )
    .map(([key, a]) => ({
      who: a.who,
      gate: a.gate,
      signed: signed.get(key) ?? 0,
      asked: asked.get(key) ?? 0,
    }));
  const own = new Map<string, number>();
  for (const f of features) for (const d of f.decisions) if (d.by !== By.HUMAN) count(own, d.by);
  // Everything spent, over the coders' changes that got through their gate (Macedo's cost
  // per accepted change): what a passed change costs, the reworks and reviews included.
  const changes = features
    .flatMap((f) => f.decisions)
    .filter((d) => d.gate === "change")
    .map((d) => d.approved);
  const ok = changes.filter(Boolean).length;
  const failed = new Map<string, number>();
  for (const f of features) for (const name of f.check_failed) count(failed, name);
  return {
    features: features.length,
    deployed: deployed.length,
    halted,
    declined: features.filter((f) => f.state === State.DECLINED).length,
    open: features.filter(isOpen).length,
    cost_usd: spent,
    first_answers,
    without_human: mostCommon(own).map(([by, n]) => ({ by, count: n })),
    cost_per_change: ok > 0 ? spent / ok : null,
    changes_approved: ok,
    changes_sent_back: changes.length - ok,
    deployed_means: deployedMeans(deployed, spans),
    failed_checks: mostCommon(failed).map(([name, n]) => ({ name, count: n })),
    weeks: byWeek(features, spans, deployed),
    changes: changeNumbers(made),
    cache: cacheNumbers(features),
  };
}

/** The `/stats` text, from the numbers of `compute`. */
export function render(c: Scorecard | null): string {
  if (!c) return "stats: no feature yet";
  const out =
    c.features > 0
      ? [
          `stats: ${c.features} features: ${c.deployed} deployed, ${c.halted} halted,` +
            `${c.declined > 0 ? ` ${c.declined} declined,` : ""}` +
            ` ${c.open} open · $${fixed(c.cost_usd, 2)}`,
        ]
      : ["stats: no feature yet"];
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
        ` ${took(d.median_s)} from request to deploy (median)`,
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
  out.push(...changeLines(c.changes));
  out.push(...cacheLines(c.cache));
  return out.join("\n");
}

export function scorecard(
  features: Feature[],
  spans: Spans,
  made: readonly ChatChange[] = [],
): string {
  return render(compute(features, spans, made));
}

export function card(orch: Orchestrator, changes: Changes): Scorecard | null {
  return compute(orch.features(), orch.spans(), changes.all());
}

export function report(orch: Orchestrator, changes: Changes): string {
  return scorecard(orch.features(), orch.spans(), changes.all());
}
