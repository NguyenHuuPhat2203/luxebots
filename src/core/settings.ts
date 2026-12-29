/**
 * What `/settings` keeps, edited from the chat box: per-role model/effort overrides, how long
 * agents' conversations stay cached, whether the gated flow is on, which tool calls ask a
 * human first, whether a watchdog reviews the chat developer's turns (and on which model), what a
 * feature may cost, what all agents together may cost in a day, and how many work at once.
 *
 * Precedence when a role is spawned: this file > the feature's (or lobby's) picked model.
 */
import { fixed, readJson, writeJson } from "../std/compat.ts";
import {
  type Alias,
  type Approval,
  asApproval,
  asEffort,
  asTtl,
  type Effort,
  type Ttl,
} from "./domain.ts";

/** The model the watchdog runs on unless `/settings watchdog on <model>` names another. */
export const WATCHDOG_MODEL: Alias = "haiku";

/** The model an analysis's answer is checked on before it is given. */
export const ANSWER_CHECK_MODEL: Alias = "haiku";

/** How many agents work at once on a personal install unless `/settings parallel` says otherwise. */
export const PARALLEL = 4;

/** What an approval mode means, as `/settings` says it. */
export const APPROVAL_NOTE: Record<Approval, string> = {
  yolo: "every tool call runs without asking",
  exec: "the developer asks before it runs a command or starts a subagent",
  "always-ask": "the developer asks before it writes a file, runs a command or starts a subagent",
};

interface RoleModel {
  readonly model: string | null;
  readonly effort: Effort | null;
}

/** settings.json: the roles' overrides under a key of their own, beside the switches. */
interface Data {
  /** a role's or a subagent's name -> its override */
  roles: Record<string, { model: string | null; effort: string | null }>;
  cache?: { ttl: string };
  flows?: { on: boolean };
  approval?: { mode: string };
  watchdog?: { model: string };
  cost?: { usd: number };
  daily?: { usd: number };
  parallel?: { agents: number };
}

const SWITCHES = ["cache", "flows", "approval"];

const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

/**
 * The file's content as `Data`. A build from before the roles had a key of their own kept each
 * role beside the switches (so none could be called `cache`, `flows` or `approval`), wrote
 * `flows.on` as the text "true" and called the approval mode `exec` `write`: all still read.
 */
function read(held: Record<string, unknown>): Data {
  const under = held.roles;
  const named = isObject(under) && Object.values(under).every(isObject);
  const overrides = named
    ? under
    : Object.fromEntries(Object.entries(held).filter(([k]) => !SWITCHES.includes(k)));
  const data: Data = { roles: {} };
  for (const [name, v] of Object.entries(overrides)) {
    if (!isObject(v)) continue;
    data.roles[name] = {
      model: typeof v.model === "string" ? v.model : null,
      effort: typeof v.effort === "string" ? v.effort : null,
    };
  }
  const { cache, flows, approval } = held;
  if (isObject(cache) && typeof cache.ttl === "string") data.cache = { ttl: cache.ttl };
  if (isObject(flows) && (flows.on === true || flows.on === "true")) data.flows = { on: true };
  if (isObject(approval) && typeof approval.mode === "string") {
    data.approval = { mode: approval.mode === "write" ? "exec" : approval.mode };
  }
  const { watchdog } = held;
  if (isObject(watchdog) && typeof watchdog.model === "string") {
    data.watchdog = { model: watchdog.model };
  }
  const { cost, daily, parallel } = held;
  if (isObject(cost) && typeof cost.usd === "number" && cost.usd > 0) data.cost = { usd: cost.usd };
  if (isObject(daily) && typeof daily.usd === "number" && daily.usd > 0) {
    data.daily = { usd: daily.usd };
  }
  if (isObject(parallel) && Number.isInteger(parallel.agents) && Number(parallel.agents) > 0) {
    data.parallel = { agents: Number(parallel.agents) };
  }
  return data;
}

export class Settings {
  private path: string;
  private readonly unpicked: Approval;

  /** `unpicked`: the approval mode until a human picks one. */
  constructor(file: string, unpicked: Approval = "exec") {
    this.path = file;
    this.unpicked = unpicked;
  }

  role(name: string): RoleModel {
    const d = this.load().roles[name];
    return { model: d?.model ?? null, effort: asEffort(d?.effort) };
  }

  set(name: string, model: string | null, effort: Effort | null = null): void {
    const data = this.load();
    if (model === null && effort === null) {
      delete data.roles[name];
    } else {
      data.roles[name] = { model, effort };
    }
    this.save(data);
  }

  /**
   * How long an agent's conversation stays in the prompt cache: "5m", "1h", or null for
   * Claude Code's default (an hour on a subscription within its usage, else 5m).
   */
  cacheTtl(): Ttl | null {
    return asTtl(this.load().cache?.ttl);
  }

  setCacheTtl(ttl: Ttl | null): void {
    const data = this.load();
    if (ttl === null) delete data.cache;
    else data.cache = { ttl };
    this.save(data);
  }

  /** Whether the gated feature flow is on: only when saved so, off when the file says nothing. */
  flowsOn(): boolean {
    return this.load().flows?.on === true;
  }

  setFlows(on: boolean): void {
    const data = this.load();
    if (on) data.flows = { on: true };
    else delete data.flows;
    this.save(data);
  }

  /** Which tool calls of a chat's developer wait for a human: as picked, else `unpicked`. */
  approval(): Approval {
    return this.pickedApproval() ?? this.unpicked;
  }

  /** The mode a human picked; null: none yet, so the page asks. */
  pickedApproval(): Approval | null {
    return asApproval(this.load().approval?.mode);
  }

  setApproval(mode: Approval): void {
    this.save({ ...this.load(), approval: { mode } });
  }

  /** The model the watchdog reviews the chat developer's turns on; null: it is off (the default). */
  watchdog(): string | null {
    return this.load().watchdog?.model ?? null;
  }

  /** `model` (an alias or a model's name) turns the watchdog on, null off. */
  setWatchdog(model: string | null): void {
    const data = this.load();
    if (model === null) delete data.watchdog;
    else data.watchdog = { model };
    this.save(data);
  }

  /** What a feature may cost in USD before it halts; null: the default (`Limits.max_cost_usd`). */
  costLimit(): number | null {
    return this.load().cost?.usd ?? null;
  }

  setCostLimit(usd: number | null): void {
    const data = this.load();
    if (usd === null) delete data.cost;
    else data.cost = { usd };
    this.save(data);
  }

  /** What every agent of the process may cost together in a day, in USD; null: no limit. */
  dailyLimit(): number | null {
    return this.load().daily?.usd ?? null;
  }

  setDailyLimit(usd: number | null): void {
    const data = this.load();
    if (usd === null) delete data.daily;
    else data.daily = { usd };
    this.save(data);
  }

  /** How many agents work at once, over every project; null: the default. */
  parallel(): number | null {
    return this.load().parallel?.agents ?? null;
  }

  setParallel(agents: number | null): void {
    const data = this.load();
    if (agents === null) delete data.parallel;
    else data.parallel = { agents };
    this.save(data);
  }

  describe(): string {
    const data = this.load();
    const lines = Object.entries(data.roles).map(
      ([r, v]) => `${r}: ${v.model || "-"} / ${v.effort || "-"}`,
    );
    if (data.cache) lines.push(`cache: conversations stay cached for ${data.cache.ttl}`);
    const mode = this.approval();
    const tail = [
      `approval: ${mode}: ${APPROVAL_NOTE[mode]}`,
      `flows: feature flow ${this.flowsOn() ? "on" : "off"}`,
      ...(data.watchdog
        ? [`watchdog: reviews the developer's turns on ${data.watchdog.model}`]
        : []),
      ...(data.cost ? [`cost: a feature halts over ${fixed(data.cost.usd, 2)} USD`] : []),
      ...(data.daily
        ? [`daily: all agents together may cost ${fixed(data.daily.usd, 2)} USD a day`]
        : []),
      ...(data.parallel
        ? [`parallel: at most ${data.parallel.agents} of the agents work at once`]
        : []),
    ];
    if (lines.length === 0) {
      return ["no overrides: every role uses the model picked in the composer", ...tail].join("\n");
    }
    return [...lines, ...tail].join("\n");
  }

  private save(data: Data): void {
    writeJson(this.path, data);
  }

  private load(): Data {
    return read(readJson<Record<string, unknown>>(this.path, {}));
  }
}
