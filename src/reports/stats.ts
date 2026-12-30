import type { Changes, ChatChange } from "../chat/changes.ts";
import type { Usage } from "../core/domain.ts";
import { GATES } from "../core/flow.ts";
import type { CacheNumbers, ChangeNumbers, Scorecard } from "../core/wire.ts";
import type { Orchestrator } from "../orchestrator/orchestrator.ts";
import {
  DecisionSource,
  type Feature,
  type FinishedRun,
  isOpen,
  State,
} from "../orchestrator/state.ts";
import type { FeatureSpan } from "../orchestrator/store.ts";
import { isoDate } from "../std/dates.ts";
import { compareCodePoints, decimals } from "../std/text.ts";

const AUTHOR_OF_GATE: Record<string, string> = { spec: "business-analyst", plan: "tech-lead" };
const WEEKS_LISTED = 6;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SHOWN_IN_HOURS_FROM_SECONDS: number = 2 * SECONDS_PER_HOUR;
const MS_PER_SECOND = 1000;
const THOUSAND = 1e3;
const MILLION = 1e6;
const DAYS_PER_WEEK = 7;
const DAYS_AFTER_MONDAY_OF_SUNDAY = 6;
const CACHE_WRITE_5M_UNITS = 1.25;
const CACHE_WRITE_1H_UNITS = 2.0;
const CACHE_READ_UNITS = 0.1;
const EXPIRED_REWRITE_SHARE = 0.8;
const FIVE_MINUTES_SECONDS: number = 5 * SECONDS_PER_MINUTE;

const percent = (ratio: number): string => `${decimals(ratio * 100, 0)}%`;

function mostCommon(counts: Map<string, number>): { name: string; count: number }[] {
  return [...counts]
    .sort((left, right) => right[1] - left[1])
    .map(([name, count]) => ({ name, count }));
}

function increment(counts: Map<string, number>, key: string, amount = 1): void {
  counts.set(key, (counts.get(key) ?? 0) + amount);
}

function countsOf(keys: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys) increment(counts, key);
  return counts;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

interface FirstAnswer {
  gate: string;
  who: string;
  approved: boolean;
}

function firstAnswers(feature: Feature): FirstAnswer[] {
  const seen = new Set<string>();
  const answers: FirstAnswer[] = [];
  for (const decision of feature.decisions) {
    const key = JSON.stringify([decision.gate, decision.taskId]);
    if (decision.passedBy !== DecisionSource.HUMAN || seen.has(key)) continue;
    seen.add(key);
    const who = AUTHOR_OF_GATE[decision.gate] || decision.role || "";
    answers.push({ gate: decision.gate, who, approved: decision.approved });
  }
  return answers;
}

function compareAnswers(left: FirstAnswer, right: FirstAnswer): number {
  const order: readonly string[] = GATES;
  return (
    order.indexOf(left.gate) - order.indexOf(right.gate) ||
    compareCodePoints(left.gate, right.gate) ||
    compareCodePoints(left.who, right.who)
  );
}

function firstAnswerRows(features: Feature[]): Scorecard["firstAnswers"] {
  const rows = new Map<string, FirstAnswer & { signed: number; asked: number }>();
  for (const answer of features.flatMap(firstAnswers)) {
    const key = JSON.stringify([answer.gate, answer.who]);
    const row = rows.get(key) ?? { ...answer, signed: 0, asked: 0 };
    row.asked += 1;
    row.signed += answer.approved ? 1 : 0;
    rows.set(key, row);
  }
  return [...rows.values()]
    .sort(compareAnswers)
    .map(({ who, gate, signed, asked }) => ({ who, gate, signed, asked }));
}

function ratioText(part: number, whole: number): string {
  return `${part}/${whole} (${percent(part / whole)})`;
}

function durationText(seconds: number): string {
  if (seconds < SHOWN_IN_HOURS_FROM_SECONDS) {
    return `${decimals(seconds / SECONDS_PER_MINUTE, 0)} min`;
  }
  return `${decimals(seconds / SECONDS_PER_HOUR, 1)} h`;
}

function tokenCountText(tokens: number): string {
  if (tokens < THOUSAND) return decimals(tokens, 0);
  if (tokens >= MILLION) return `${decimals(tokens / MILLION, 1)}M`;
  return `${decimals(tokens / THOUSAND, 0)}k`;
}

function usageOf(run: FinishedRun): Partial<Usage> {
  return run.usage ?? {};
}

function isCounted(run: FinishedRun): boolean {
  return Object.keys(usageOf(run)).length > 0;
}

interface Resumptions {
  resumed: number;
  expired: number;
  rewritten: number;
  rewrittenWithinHour: number;
}

function countResumption(totals: Resumptions, previous: FinishedRun, run: FinishedRun): void {
  totals.resumed += 1;
  const held = usageOf(previous).context ?? 0;
  const written = usageOf(run).cacheWrite ?? 0;
  if (!held || run.changed.length > 0 || written < EXPIRED_REWRITE_SHARE * held) return;
  totals.expired += 1;
  totals.rewritten += held;
  const gap = run.start - previous.at;
  if (gap >= FIVE_MINUTES_SECONDS && gap <= SECONDS_PER_HOUR) totals.rewrittenWithinHour += held;
}

function resumptionsOf(features: Feature[]): Resumptions {
  const totals: Resumptions = { resumed: 0, expired: 0, rewritten: 0, rewrittenWithinHour: 0 };
  for (const feature of features) {
    const lastByRole = new Map<string, FinishedRun>();
    for (const run of feature.runs) {
      const previous = lastByRole.get(run.role);
      lastByRole.set(run.role, run);
      if (run.resumed && previous && isCounted(previous) && isCounted(run)) {
        countResumption(totals, previous, run);
      }
    }
  }
  return totals;
}

function tokenTotals(runs: FinishedRun[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const run of runs) {
    for (const [name, tokens] of Object.entries(usageOf(run))) increment(totals, name, tokens);
  }
  return totals;
}

function hourCacheNet(rewrittenWithinHour: number, written5m: number): number {
  return (
    rewrittenWithinHour * (CACHE_WRITE_5M_UNITS - CACHE_READ_UNITS) -
    written5m * (CACHE_WRITE_1H_UNITS - CACHE_WRITE_5M_UNITS)
  );
}

function cacheNumbers(features: Feature[]): CacheNumbers | null {
  const runs = features.flatMap((feature) => feature.runs).filter(isCounted);
  if (runs.length === 0) return null;
  const totals = tokenTotals(runs);
  const total = (name: string): number => totals.get(name) ?? 0;
  if (!(total("input") + total("cacheRead") + total("cacheWrite"))) return null;
  const { resumed, expired, rewritten, rewrittenWithinHour } = resumptionsOf(features);
  const numbers: CacheNumbers = {
    runs: runs.length,
    input: total("input"),
    cacheRead: total("cacheRead"),
    cacheWrite: total("cacheWrite"),
    cacheWrite1h: total("cacheWrite1h"),
    resumed,
    expired,
    rewritten,
    changed: runs.filter((run) => run.resumed && run.changed.length > 0).length,
  };
  const written5m = total("cacheWrite") - total("cacheWrite1h");
  if (rewrittenWithinHour && written5m) {
    numbers.hourNet = hourCacheNet(rewrittenWithinHour, written5m);
  }
  return numbers;
}

function cacheLines(numbers: CacheNumbers | null): string[] {
  if (numbers === null) return [];
  const { runs, input, cacheRead, cacheWrite, cacheWrite1h, resumed, expired } = numbers;
  const seen = input + cacheRead + cacheWrite;
  const hour = cacheWrite ? ` (${percent(cacheWrite1h / cacheWrite)} kept for an hour)` : "";
  const lines = [
    `Prompt cache (${runs} agent runs): ${percent(cacheRead / seen)} of their input` +
      ` was read from it; ${tokenCountText(cacheRead)} read, ` +
      `${tokenCountText(cacheWrite)} written${hour}, ${tokenCountText(input)} uncached`,
  ];
  if (resumed) {
    lines.push(
      `Resumed sessions: ${resumed}; ${expired} found their cache expired and wrote` +
        ` ${tokenCountText(numbers.rewritten)} tokens to it again`,
    );
  }
  if (numbers.changed) {
    lines.push(
      `${numbers.changed} came back on another model or tool set, which no cache survives`,
    );
  }
  if (numbers.hourNet !== undefined) {
    const verdict = numbers.hourNet > 0 ? "saved" : "cost";
    lines.push(
      `\`/settings cache 1h\` would have ${verdict} about ` +
        `${tokenCountText(Math.abs(numbers.hourNet))} input-token equivalents on these features`,
    );
  }
  return lines;
}

type Spans = ReadonlyMap<string, FeatureSpan>;

function deployedMeans(deployed: Feature[], spans: Spans): Scorecard["deployedMeans"] {
  if (deployed.length === 0) return null;
  const secondsTaken = (feature: Feature): number => {
    const span = spans.get(feature.id);
    return span ? span.lastAt - span.firstAt : 0;
  };
  return {
    costUsd: sum(deployed.map((feature) => feature.costUsd)) / deployed.length,
    fixRounds: sum(deployed.map((feature) => feature.fixRound)) / deployed.length,
    medianS: median(deployed.map(secondsTaken)),
  };
}

function mondayOf(epochSeconds: number): string {
  const day = new Date(epochSeconds * MS_PER_SECOND);
  const sinceMonday = (day.getDay() + DAYS_AFTER_MONDAY_OF_SUNDAY) % DAYS_PER_WEEK;
  return isoDate(new Date(day.getFullYear(), day.getMonth(), day.getDate() - sinceMonday));
}

interface Week<Item> {
  readonly week: string;
  readonly items: Item[];
}

function latestWeeks<Item>(
  items: readonly Item[],
  startedAt: (item: Item) => number,
): Week<Item>[] {
  const weeks = new Map<string, Item[]>();
  for (const item of items) {
    const monday = mondayOf(startedAt(item));
    const inWeek = weeks.get(monday);
    if (inWeek) inWeek.push(item);
    else weeks.set(monday, [item]);
  }
  if (weeks.size <= 1) return [];
  return [...weeks]
    .sort(([left], [right]) => compareCodePoints(left, right))
    .slice(-WEEKS_LISTED)
    .map(([week, inWeek]) => ({ week, items: inWeek }));
}

function signedFirstPct(features: Feature[]): number | null {
  const answers = features.flatMap(firstAnswers);
  if (answers.length === 0) return null;
  return (answers.filter((answer) => answer.approved).length / answers.length) * 100;
}

function featureWeeks(features: Feature[], spans: Spans): Scorecard["weeks"] {
  const startedAt = (feature: Feature): number => spans.get(feature.id)?.firstAt ?? 0;
  return latestWeeks(features, startedAt).map(({ week, items }) => ({
    week,
    started: items.length,
    deployed: items.filter((feature) => feature.state === State.DEPLOYED).length,
    signedFirstPct: signedFirstPct(items),
    avgCostUsd: sum(items.map((feature) => feature.costUsd)) / items.length,
  }));
}

function isPassed(change: ChatChange): boolean {
  return change.state === "approved" || change.state === "auto";
}

function costPerApproved(changes: readonly ChatChange[]): number | null {
  const approved = changes.filter(isPassed).length;
  return approved > 0 ? sum(changes.map((change) => change.costUsd)) / approved : null;
}

function changesIn(changes: readonly ChatChange[], state: ChatChange["state"]): number {
  return changes.filter((change) => change.state === state).length;
}

function changeWeeks(made: readonly ChatChange[]): ChangeNumbers["weeks"] {
  return latestWeeks(made, (change) => change.openedAt).map(({ week, items }) => ({
    week,
    changes: items.length,
    approved: items.filter(isPassed).length,
    sentBack: changesIn(items, "rejected"),
    costPerApproved: costPerApproved(items),
  }));
}

function changeNumbers(made: readonly ChatChange[]): ChangeNumbers | null {
  if (made.length === 0) return null;
  const failed = made
    .flatMap((change) => change.rounds)
    .flatMap((round) => round.results)
    .filter((check) => check.ok === false)
    .map((check) => check.name);
  return {
    total: made.length,
    open: changesIn(made, "open"),
    byChecks: changesIn(made, "auto"),
    byHuman: changesIn(made, "approved"),
    sentBack: changesIn(made, "rejected"),
    costUsd: sum(made.map((change) => change.costUsd)),
    costPerApproved: costPerApproved(made),
    failedChecks: mostCommon(countsOf(failed)),
    weeks: changeWeeks(made),
  };
}

function changeWeekLine(week: ChangeNumbers["weeks"][number]): string {
  const each = week.costPerApproved !== null ? `$${decimals(week.costPerApproved, 2)}` : "-";
  return (
    `- ${week.week}: ${week.changes} made, ${week.approved} approved, ${week.sentBack} sent back,` +
    ` ${each} per approved`
  );
}

function failedChecksText(failed: { name: string; count: number }[]): string {
  return failed.map((check) => `${check.name} ${check.count}x`).join(", ");
}

function changeLines(numbers: ChangeNumbers | null): string[] {
  if (numbers === null) return [];
  const approved = numbers.byChecks + numbers.byHuman;
  const closed = approved + numbers.sentBack;
  const lines = [
    `Changes: ${numbers.total}: ${numbers.byChecks} approved by the checks, ` +
      `${numbers.byHuman} by a human, ${numbers.sentBack} sent back, ${numbers.open} open` +
      ` · $${decimals(numbers.costUsd, 2)}`,
  ];
  if (closed > 0) lines.push(`Approved the first time: ${ratioText(approved, closed)}`);
  if (numbers.costPerApproved !== null) {
    lines.push(`Cost per approved change: $${decimals(numbers.costPerApproved, 2)}`);
  }
  if (numbers.failedChecks.length > 0) {
    lines.push(`Checks that failed on a change: ${failedChecksText(numbers.failedChecks)}`);
  }
  if (numbers.weeks.length > 0) {
    lines.push("Changes by the week they were made:", ...numbers.weeks.map(changeWeekLine));
  }
  return lines;
}

function coderChangeNumbers(
  features: Feature[],
  spentUsd: number,
): Pick<Scorecard, "costPerChange" | "changesApproved" | "changesSentBack"> {
  const verdicts = features
    .flatMap((feature) => feature.decisions)
    .filter((decision) => decision.gate === "change");
  const approved = verdicts.filter((decision) => decision.approved).length;
  return {
    costPerChange: approved > 0 ? spentUsd / approved : null,
    changesApproved: approved,
    changesSentBack: verdicts.length - approved,
  };
}

function gatesWithoutHuman(features: Feature[]): Scorecard["withoutHuman"] {
  const passers = features
    .flatMap((feature) => feature.decisions)
    .filter((decision) => decision.passedBy !== DecisionSource.HUMAN)
    .map((decision) => decision.passedBy);
  return mostCommon(countsOf(passers)).map(({ name, count }) => ({ by: name, count }));
}

function statesOf(
  features: Feature[],
): Pick<Scorecard, "features" | "deployed" | "halted" | "declined" | "open"> {
  const inState = (state: State): number =>
    features.filter((feature) => feature.state === state).length;
  return {
    features: features.length,
    deployed: inState(State.DEPLOYED),
    halted: inState(State.HALTED),
    declined: inState(State.DECLINED),
    open: features.filter(isOpen).length,
  };
}

export function computeScorecard(
  features: Feature[],
  spans: Spans,
  made: readonly ChatChange[] = [],
): Scorecard | null {
  if (features.length === 0 && made.length === 0) return null;
  const deployed = features.filter((feature) => feature.state === State.DEPLOYED);
  const spentUsd = sum(features.map((feature) => feature.costUsd));
  return {
    ...statesOf(features),
    costUsd: spentUsd,
    firstAnswers: firstAnswerRows(features),
    withoutHuman: gatesWithoutHuman(features),
    ...coderChangeNumbers(features, spentUsd),
    deployedMeans: deployedMeans(deployed, spans),
    failedChecks: mostCommon(countsOf(features.flatMap((feature) => feature.checkFailed))),
    weeks: featureWeeks(features, spans),
    changes: changeNumbers(made),
    cache: cacheNumbers(features),
  };
}

function headLine(scores: Scorecard): string {
  if (scores.features === 0) return "stats: no feature yet";
  const declined = scores.declined > 0 ? ` ${scores.declined} declined,` : "";
  return (
    `stats: ${scores.features} features: ${scores.deployed} deployed, ${scores.halted} halted,` +
    `${declined} ${scores.open} open · $${decimals(scores.costUsd, 2)}`
  );
}

function gateLines(scores: Scorecard): string[] {
  const lines: string[] = [];
  if (scores.firstAnswers.length > 0) {
    lines.push("Signed the first time a human was asked:");
    for (const answer of scores.firstAnswers) {
      const what = answer.who ? `${answer.gate} · ${answer.who}` : answer.gate;
      lines.push(`- ${what}: ${ratioText(answer.signed, answer.asked)}`);
    }
  }
  if (scores.withoutHuman.length > 0) {
    const said = scores.withoutHuman.map((passed) => `${passed.count} by ${passed.by}`).join(", ");
    lines.push(`Gates that passed without a human: ${said}`);
  }
  return lines;
}

function outcomeLines(scores: Scorecard): string[] {
  const lines: string[] = [];
  if (scores.costPerChange !== null) {
    lines.push(
      `Cost per approved change: $${decimals(scores.costPerChange, 2)}` +
        ` (${scores.changesApproved} approved, ${scores.changesSentBack} sent back)`,
    );
  }
  const means = scores.deployedMeans;
  if (means) {
    lines.push(
      `A deployed feature: $${decimals(means.costUsd, 2)},` +
        ` ${decimals(means.fixRounds, 1)} fix rounds,` +
        ` ${durationText(means.medianS)} from request to deploy (median)`,
    );
  }
  if (scores.failedChecks.length > 0) {
    lines.push(`Checks that failed on a coder's change: ${failedChecksText(scores.failedChecks)}`);
  }
  return lines;
}

function featureWeekLine(week: Scorecard["weeks"][number]): string {
  const signed =
    week.signedFirstPct !== null ? `${decimals(week.signedFirstPct, 0)}% signed first time` : "-";
  return (
    `- ${week.week}: ${week.started} started, ${week.deployed} deployed,` +
    ` ${signed}, $${decimals(week.avgCostUsd, 2)} each`
  );
}

export function renderScorecard(scores: Scorecard | null): string {
  if (!scores) return "stats: no feature yet";
  const weeks =
    scores.weeks.length > 0
      ? ["By the week a feature started:", ...scores.weeks.map(featureWeekLine)]
      : [];
  return [
    headLine(scores),
    ...gateLines(scores),
    ...outcomeLines(scores),
    ...weeks,
    ...changeLines(scores.changes),
    ...cacheLines(scores.cache),
  ].join("\n");
}

export function scorecard(
  features: Feature[],
  spans: Spans,
  made: readonly ChatChange[] = [],
): string {
  return renderScorecard(computeScorecard(features, spans, made));
}

type History = Pick<Orchestrator, "features" | "spans">;

export function scorecardOf(orchestrator: History, changes: Changes): Scorecard | null {
  return computeScorecard(orchestrator.features(), orchestrator.spans(), changes.all());
}

export function scorecardText(orchestrator: History, changes: Changes): string {
  return scorecard(orchestrator.features(), orchestrator.spans(), changes.all());
}
