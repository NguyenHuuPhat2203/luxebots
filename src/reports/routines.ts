/**
 * Routines: work a project does on a schedule, unasked. Each run is a fresh agent that is
 * told what it reported last time and says only what changed; nothing new means no
 * notification. Kinds:
 * - a routine (`add`) reads the repo: it cannot change it or run a command. When the repo
 *   declares checks (`checks`), the harness runs them first and hands it the results.
 * - `cleanup` also proposes work: each proposal starts a gated feature, so a human still
 *   approves every change.
 * - `report` writes the report of the work since its last one, from what the harness hands it:
 *   the commits, the uncommitted changes, the features of the AI team that moved.
 * - `news` searches the web on a topic instead: no file, no command.
 * - `memory` lints the project's memory (`memory`) and, when that finds something,
 *   has a model propose a clean-up that a human applies one by one (`/memory apply <n>`).
 * Each report may also go to a Slack channel: the webhook is `routines.slack_webhook:<project>:<id>`
 * in the home's `Secrets`, read when a report is sent.
 *
 * <project>/routines.json   the routines, with each one's last run and last report
 */
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { personaPrompt, READ_TOOLS, WEB_TOOLS } from "../agents/agents.ts";
import type { Brain } from "../brains/brain.ts";
import { newBrainRequest } from "../core/domain.ts";
import { text as checksText } from "../core/flow.ts";
import { homeDir } from "../core/home.ts";
import { Secrets } from "../core/secrets.ts";
import type { RoutineKind, RoutineStatus } from "../core/wire.ts";
import * as slack from "../integrations/slack.ts";
import type { Memory } from "../memory/index.ts";
import type { Orchestrator } from "../orchestrator/orchestrator.ts";
import { type Feature, isOpen, State, title, waitingGate } from "../orchestrator/state.ts";
import type { Links } from "../orchestrator/store.ts";
import * as checks from "../repo/checks.ts";
import { gitRun } from "../repo/repo.ts";
import { Lock } from "../std/aio.ts";
import {
  dayMonthTime,
  decimals,
  errorText,
  hourMinute,
  InvalidValueError,
  isoDate,
  isoSeconds,
  type Json,
  readJson,
} from "../std/compat.ts";

export const ROUTINES_CHAT = "web:routines"; // the lobby chat their reports go to
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const WHEN = new RegExp(
  `^(?:(?:daily|weekly (?:${DAYS.join("|")})) (?:[01]\\d|2[0-3]):[0-5]\\d|every [1-9]\\d*[mh])`,
);
const MIN_EVERY_MINUTES = 5; // minutes between two runs of an `every` routine: each run is a model call
const LAST_REPORT_CHARS = 2000; // characters of the last report a run is shown
const MAX_OPEN_CLEANUP_FEATURES = 3; // features of clean-up routines open at a time
const CLEANUP_OFF =
  "a clean-up opens gated features and the feature flow is off: /settings flows on turns it on";
const CLEANUP =
  "Look for leftovers in this repo: code nothing uses any more (functions, files, exports," +
  " dependencies) and documentation that describes behaviour the code no longer has. Put" +
  " each one in `requests`, the most certain first, at most 3.";
const REQUEST =
  "A clean-up proposed by a scheduled routine that read the repo (nobody asked for it;" +
  " check that it is true before doing it):\n\n";
const REPORT =
  "Write the report of the work on this repository since {since}, for the team's channel," +
  " from the facts below: the commits, the uncommitted changes, and the features the AI team" +
  " (luxebots) moved. Group by topic, not by commit: what was done, what is in progress or" +
  " waits for a human (name the gate), what is stuck (halted, failing checks). A few lines," +
  " names and numbers exact, nothing that is not in the facts; read the repo when a change" +
  " needs it. `new` is false when the facts show no work.";
const PROPOSE =
  "Propose at most 10 changes to this memory: retire facts that are wrong or replaced (read" +
  " the code they cite when one is marked changed since), merge topics that name the same" +
  " thing, rewrite duplicates into one fact. Every proposal says why. `ids` of a retire or" +
  " a rewrite are fact ids like #12; of a merge, the two topic names exactly as a `close" +
  " topics` line gives them, the first folded into the second. `text` is the new fact of a" +
  " rewrite, else empty. Your proposals replace the" +
  " earlier ones: list again every proposal from your last report that still holds.";
const STATUS_LINES_SHOWN = 40; // lines of `git status` a report routine is handed
const SCHEMA = {
  type: "object",
  properties: {
    new: { type: "boolean" },
    report: { type: "string" },
    requests: { type: "array", maxItems: 3, items: { type: "string" } },
  },
  required: ["new", "report", "requests"],
  additionalProperties: false,
};
const PROPOSAL = {
  type: "object",
  properties: {
    op: { enum: ["retire", "merge", "rewrite"] },
    ids: { type: "array", items: { type: "string" } },
    text: { type: "string" },
    why: { type: "string" },
  },
  required: ["op", "ids", "text", "why"],
  additionalProperties: false,
};
const MEMORY_SCHEMA = {
  type: "object",
  properties: {
    new: { type: "boolean" },
    report: { type: "string" },
    proposals: { type: "array", maxItems: 10, items: PROPOSAL },
  },
  required: ["new", "report", "proposals"],
  additionalProperties: false,
};

/** What a routine's agent answers (its output schema); the kinds fill the fields they ask for. */
interface Output {
  new?: boolean;
  report: string;
  proposals?: unknown[];
  requests: string[];
}

interface Routine {
  id: string;
  /** "daily 08:00" | "weekly fri 17:00" | "every 30m" */
  when: string;
  prompt: string;
  model: string;
  /** what it does: `cleanup`'s `requests` start gated features, `report` covers the work since its last run when it has reported before, else the last day (`Routines.work`), `news` looks `prompt` up on the web, `memory` lints the memory and proposes a clean-up (`/memory apply`) */
  kind: RoutineKind;
  /** local time, ISO: when it last ran, or was added */
  lastRun: string;
  /** what it last had to say */
  lastReport: string;
  costUsd: number;
  /** the clock skips it; `/routine run` still runs it */
  paused: boolean;
}

/** A routine with its defaults, in the order routines.json keeps its keys. */
function newRoutine(init: Pick<Routine, "id" | "when" | "prompt"> & Partial<Routine>): Routine {
  return {
    id: init.id,
    when: init.when,
    prompt: init.prompt,
    model: init.model ?? "haiku",
    kind: init.kind ?? "custom",
    lastRun: init.lastRun ?? "",
    lastReport: init.lastReport ?? "",
    costUsd: init.costUsd ?? 0.0,
    paused: init.paused ?? false,
  };
}

/** A routine as routines.json kept it before `kind`: four booleans, of which memory wins over cleanup, report, news. */
type StoredRoutine = Partial<Routine> &
  Pick<Routine, "id" | "when" | "prompt"> &
  Partial<Record<"cleanup" | "report" | "news" | "memory", boolean>>;

function loadRoutine(r: StoredRoutine): Routine {
  const { cleanup, report, news, memory, ...rest } = r;
  const old: RoutineKind = memory
    ? "memory"
    : cleanup
      ? "cleanup"
      : report
        ? "report"
        : news
          ? "news"
          : "custom";
  return newRoutine({ ...rest, kind: r.kind ?? old });
}

/** A routine asked for in a way that fits no kind: the command answers with its usage text. */
export class RoutineMisfit extends InvalidValueError {}

/** `<when> <rest>` -> [when, rest]. A `Misfit` when `arg` does not start with a time; a ValueError names a time that is too often. */
export function splitWhen(arg: string): [string, string] {
  const m = WHEN.exec(arg);
  if (m === null || arg.slice(m[0].length, m[0].length + 1).trim() !== "") {
    throw new RoutineMisfit(`not a time: ${arg.slice(0, 20)}`);
  }
  const when = m[0];
  if (when.startsWith("every") && everyMs(when) < MIN_EVERY_MINUTES * 60_000) {
    throw new InvalidValueError(`every: ${MIN_EVERY_MINUTES}m at least (each run is a model call)`);
  }
  return [when, arg.slice(m[0].length).trim()];
}

function everyMs(when: string): number {
  const n = when.split(" ")[1];
  return Number(n.slice(0, -1)) * (n.endsWith("h") ? 60 : 1) * 60_000;
}

/** `datetime.fromisoformat` of the local, zone-less text routines.json keeps. */
function fromIso(text: string): Date {
  const d = new Date(text);
  if (text === "" || Number.isNaN(d.getTime())) {
    throw new InvalidValueError(`Invalid isoformat string: '${text}'`);
  }
  return d;
}

/**
 * A scheduled time has passed since `last` (when it last ran, or was added). Times
 * missed while the server was off count once.
 */
export function due(when: string, last: Date, now: Date): boolean {
  return nextRun(when, last) <= now;
}

/** The first scheduled time after `last`. */
export function nextRun(when: string, last: Date): Date {
  if (when.startsWith("every")) return new Date(last.getTime() + everyMs(when));
  const parts = when.split(" ");
  const kind = parts[0];
  const at = parts[parts.length - 1];
  const slot = new Date(last);
  slot.setHours(Number(at.slice(0, 2)), Number(at.slice(3)), 0, 0);
  if (kind === "weekly") {
    const weekday = (slot.getDay() + 6) % 7; // Monday is 0
    slot.setDate(slot.getDate() + ((DAYS.indexOf(parts[1]) - weekday + 7) % 7));
  }
  if (slot <= last) slot.setDate(slot.getDate() + (kind === "weekly" ? 7 : 1));
  return slot;
}

/** What one run of a routine may spend: few calls and little money, whatever its kind. */
const ROUTINE_RUN = { maxCalls: 25, maxBudgetUsd: 0.5 } as const;

/** What each kind runs with; `title` is what its notes and the list call it. */
const KINDS: Record<
  RoutineKind,
  {
    persona: string;
    tools: readonly string[];
    schema: Json;
    runsChecks: boolean;
    /** it is Claude Code with the repo's CLAUDE.md (news looks at the web, not the repo) */
    claudeCode: boolean;
    /** `add`: the prompt the kind brings itself (null: the human gives it) */
    fixed: string | null;
    /** `add`: the human must give one (report: how to write it, if anything) */
    asks: boolean;
    /** it opens gated features: refused and skipped while the feature flow is off */
    needsFlow: boolean;
    title: (r: Pick<Routine, "kind" | "prompt">, repo: string) => string;
  }
> = {
  custom: {
    persona: "routine",
    tools: READ_TOOLS,
    schema: SCHEMA,
    runsChecks: true,
    claudeCode: true,
    fixed: null,
    asks: true,
    needsFlow: false,
    title: (r) => r.prompt.slice(0, 60),
  },
  cleanup: {
    persona: "routine",
    tools: READ_TOOLS,
    schema: SCHEMA,
    runsChecks: true,
    claudeCode: true,
    fixed: CLEANUP,
    asks: false,
    needsFlow: true,
    title: () => "cleanup",
  },
  report: {
    persona: "routine",
    tools: READ_TOOLS,
    schema: SCHEMA,
    runsChecks: true,
    claudeCode: true,
    fixed: null,
    asks: false,
    needsFlow: false,
    title: (_, repo) => `report on ${path.basename(repo)}`,
  },
  news: {
    persona: "news",
    tools: WEB_TOOLS, // a news routine's only tools: no file, no command
    schema: SCHEMA,
    runsChecks: false,
    claudeCode: false,
    fixed: null,
    asks: true,
    needsFlow: false,
    title: (r) => `news: ${r.prompt.slice(0, 60)}`,
  },
  memory: {
    persona: "routine",
    tools: READ_TOOLS,
    schema: MEMORY_SCHEMA,
    runsChecks: false,
    claudeCode: true,
    fixed: PROPOSE,
    asks: false,
    needsFlow: false,
    title: () => "memory clean-up",
  },
};

/** What `Routines` takes besides what it works on: its collaborators, its clock and its Slack post (tests replace the last two). */
export interface RoutinesOptions {
  /** the project's memory; none: a memory clean-up has nothing to read */
  memory: Memory | null;
  links: Links;
  /** posts to the routines chat */
  notify: (text: string) => void;
  /** local time */
  now?: () => Date;
  post?: slack.Post;
  /** where the Slack webhooks are kept (default: the home's store) */
  secrets?: Secrets;
  /** which project's webhooks these are, in their names (default: the name of the project's folder) */
  scope?: string;
}

/** What a run asks the model: `parts`, with the memory when it is a memory run's to propose on; or `done`, the run's own end when there is nothing to ask (`true`: a note was already posted; `false`: nothing new). */
type RunPlan = { parts: string[]; graph?: Memory } | { done: boolean };

export class Routines {
  private items: Routine[];
  private readonly file: string;
  private readonly repo: string;
  private readonly brain: Brain;
  private readonly orch: Orchestrator;
  private readonly memory: Memory | null;
  private readonly links: Links;
  private readonly notify: (text: string) => void;
  private readonly now: () => Date;
  private readonly post: slack.Post;
  private readonly secrets: Secrets;
  private readonly scope: string;
  private readonly busy = new Lock(); // the clock and /routine run never overlap

  constructor(file: string, repo: string, brain: Brain, orch: Orchestrator, opts: RoutinesOptions) {
    this.file = file;
    this.repo = repo;
    this.brain = brain;
    this.orch = orch;
    this.memory = opts.memory;
    this.links = opts.links;
    this.notify = opts.notify;
    this.now = opts.now ?? (() => new Date());
    this.post = opts.post ?? slack.post;
    this.secrets = opts.secrets ?? Secrets.in(homeDir());
    this.scope = opts.scope ?? path.basename(path.dirname(file));
    this.items = readJson<StoredRoutine[]>(file, []).map(loadRoutine);
  }

  private save(): void {
    writeFileSync(this.file, JSON.stringify(this.items, null, 1), "utf-8");
  }

  /** The store's name of a routine's Slack webhook. */
  private hook(r: Routine): string {
    return `routines.slack_webhook:${this.scope}:${r.id}`;
  }

  /** What a screen shows of each routine: no Slack URL (a secret), only whether there is one. */
  status(): RoutineStatus[] {
    return this.items.map((r) => ({
      id: r.id,
      kind: r.kind,
      when: r.when,
      model: r.model,
      prompt: r.prompt,
      slack: this.secrets.has(this.hook(r)),
      paused: r.paused,
      lastRun: r.lastRun,
      nextRun: r.paused ? null : isoSeconds(nextRun(r.when, fromIso(r.lastRun))),
      costUsd: r.costUsd,
    }));
  }

  /**
   * Called by the server's clock: run what is due. A failure is a note, and the
   * routine waits for its next time.
   */
  async tick(): Promise<void> {
    for (const r of [...this.items]) {
      if (!r.paused && due(r.when, fromIso(r.lastRun), this.now())) {
        try {
          await this.run(r);
        } catch (e) {
          // the clock outlives one bad run
          this.notify(`routine ${r.id} failed: ${errorText(e)}`);
        }
      }
    }
  }

  /** One run -> whether it had something new to say (then it is a note). */
  private async run(r: Routine): Promise<boolean> {
    return this.busy.run(async () => {
      const last = r.lastRun;
      const now = this.now();
      r.lastRun = isoSeconds(now);
      this.save();
      const kind = r.kind;
      if (KINDS[kind].needsFlow && !this.orch.flowsOn) {
        this.notify(`routine ${r.id} skipped: ${CLEANUP_OFF}`);
        return false;
      }
      const k = KINDS[kind];
      const brief = await this.brief(r, kind, last, now);
      if ("done" in brief) return brief.done;
      const { parts, graph } = brief;
      if (k.runsChecks) {
        const declared = checks.loadOrNone(this.repo); // a broken file: no checks, as for the lobby
        if (declared !== null && declared.commands.size > 0) {
          const results = await checks.runChecks(this.repo, declared);
          parts.push(
            `The repo's declared checks, run by the harness just now:\n${checksText(results)}`,
          );
        }
      }
      parts.push(
        r.lastReport !== ""
          ? `Your last report, from ${last}:\n${r.lastReport.slice(0, LAST_REPORT_CHARS)}`
          : "This is your first run: there is no earlier report.",
      );
      const result = await this.brain.run(
        newBrainRequest({
          systemPrompt: personaPrompt(k.persona),
          instruction: parts.filter((p) => p !== "").join("\n\n"),
          cwd: this.repo,
          model: r.model,
          effort: "low",
          tools: k.tools,
          outputSchema: k.schema,
          ...ROUTINE_RUN,
          claudeCode: k.claudeCode,
        }),
      );
      r.costUsd += result.costUsd;
      this.save();
      if (result.isError) throw new Error(result.error || result.text);
      const out = (result.structured ?? {}) as Output; // the model's JSON, read once here
      if (!out.new) return false;
      r.lastReport = out.report;
      const lines = [`routine ${r.id} · ${this.title(r)}`, out.report];
      if (graph !== undefined) {
        const shown = graph.cleanup.propose(out.proposals ?? []);
        if (shown.length > 0) lines.push(...shown, "/memory apply <n> applies one.");
      }
      if (k.needsFlow) lines.push(...(await this.openFeatures(out.requests)));
      this.save();
      await this.deliver(r, lines.join("\n"));
      return true;
    });
  }

  /**
   * What a run asks the model, by kind; `done` when there is nothing to ask: whether the
   * run posted a note (the memory has no lint to read, or nothing was found).
   */
  private async brief(r: Routine, kind: RoutineKind, last: string, now: Date): Promise<RunPlan> {
    switch (kind) {
      case "news":
        // without the repo's settings and Claude Code's prompt: the time is said
        return {
          parts: [`It is now ${isoDate(now)} ${hourMinute(now)}. Look for news on: ${r.prompt}`],
        };
      case "report": {
        // The first report covers a day; each next one what came after the last.
        const since =
          r.lastReport !== "" ? fromIso(last) : new Date(now.getTime() - 24 * 3_600_000);
        return {
          parts: [REPORT.replace("{since}", dayMonthTime(since)), r.prompt, await this.work(since)],
        };
      }
      case "memory": {
        const g = this.memory;
        if (g === null) {
          this.notify(`routine ${r.id} · ${this.title(r)}\nthere is no memory here`);
          return { done: true };
        }
        const found = g.cleanup.lint();
        if (found.length === 0) return { done: false };
        return {
          parts: [
            r.prompt,
            `What the harness's lint found:\n${found.map((f) => f.line).join("\n")}`,
            `The kept facts those lines concern:\n${g.cleanup.context(found)}`,
          ],
          graph: g,
        };
      }
      default:
        return { parts: [r.prompt] };
    }
  }

  /** A report is a note in the Routines chat, and in Slack when the routine has a channel. */
  private async deliver(r: Routine, text: string): Promise<void> {
    this.notify(text);
    const url = this.secrets.get(this.hook(r));
    if (url === null) return;
    await slack.deliver(this.post, url, text, (why) =>
      this.notify(`routine ${r.id}: the report did not reach Slack: ${why}`),
    );
  }

  /**
   * What a report routine writes from: the commits since `since`, the uncommitted
   * changes, and this project's features whose last event came after it.
   */
  private async work(since: Date): Promise<string> {
    const log = await gitOutput(this.repo, [
      "log",
      `--since=${isoSeconds(since)}`,
      "-n",
      "50",
      "--date=format:%d/%m %H:%M",
      "--format=%h %ad %an: %s",
    ]);
    let status = (await gitOutput(this.repo, ["status", "--short"])).split(/\r\n|[\n\r]/);
    if (status.length === 1 && status[0] === "") status = [];
    if (status.length > STATUS_LINES_SHOWN) {
      status = [
        ...status.slice(0, STATUS_LINES_SHOWN),
        `... and ${status.length - STATUS_LINES_SHOWN} more`,
      ];
    }
    const spans = this.orch.spans();
    const moved = this.orch
      .features()
      .filter((f) => (spans.get(f.id) ?? [0, 0])[1] >= since.getTime() / 1000);
    return [
      `Commits since then (git log):\n${log || "(none)"}`,
      `Uncommitted changes (git status):\n${status.join("\n") || "(none)"}`,
      "Features of the AI team that moved since then (id · title · where · cost so" +
        ` far):\n${moved.map(featureLine).join("\n") || "(none)"}`,
    ].join("\n\n");
  }

  /** What a routine is about, as its notes and the list name it. */
  title(r: Pick<Routine, "kind" | "prompt">): string {
    return KINDS[r.kind].title(r, this.repo);
  }

  /**
   * Each proposal starts a gated feature, `OPEN` of them open at most: the rest
   * wait for a later run instead of piling up at the gates.
   */
  private async openFeatures(requests: string[]): Promise<string[]> {
    const mine = this.links.features(ROUTINES_CHAT).map((fid) => this.orch.feature(fid));
    const room = MAX_OPEN_CLEANUP_FEATURES - mine.filter(isOpen).length;
    const out: string[] = [];
    for (const request of requests.slice(0, Math.max(room, 0))) {
      const fid = await this.orch.startFeature(REQUEST + request, { chat: ROUTINES_CHAT });
      out.push(`→ feature ${fid} opened: ${request.slice(0, 120)}`);
    }
    const left = requests.length - out.length;
    if (left > 0)
      out.push(
        `(${left} more left for a later run: ${MAX_OPEN_CLEANUP_FEATURES} of its features are open)`,
      );
    return out;
  }

  private find(rid: string): Routine {
    const r = this.items.find((x) => x.id === rid);
    if (r === undefined) throw new InvalidValueError(`no routine ${rid}: /routine lists them`);
    return r;
  }

  /**
   * A routine of `kind` (add: `prompt` names what to look at; cleanup; report: how to write
   * it, if anything; news: the topic) -> it. A `Misfit` when the prompt does not fit the kind
   * (a kind with a prompt of its own takes none, one that asks for it needs it).
   */
  add(kind: RoutineKind, spec: { when: string; model: string; prompt: string }): Routine {
    const k = KINDS[kind];
    if (k.needsFlow && !this.orch.flowsOn) throw new InvalidValueError(CLEANUP_OFF);
    const { when, model, prompt } = spec;
    if ((k.fixed !== null && prompt !== "") || (k.asks && prompt === "")) {
      throw new RoutineMisfit(`${kind}: ${prompt === "" ? "needs" : "takes no"} text`);
    }
    const r = newRoutine({
      id: randomBytes(2).toString("hex"),
      when,
      prompt: k.fixed ?? prompt,
      model: model || "haiku",
      lastRun: isoSeconds(this.now()), // its first run: the next time
      kind,
    });
    this.items.push(r);
    this.save();
    return r;
  }

  /**
   * Where routine `rid`'s reports also go: the Slack channel at `url`, or (null) the Routines
   * chat only. A test message first: a wrong URL is said now, not at the next report.
   */
  async slackTo(rid: string, url: string | null): Promise<void> {
    const r = this.find(rid);
    if (url === null) {
      this.secrets.drop(this.hook(r));
      return;
    }
    const hello = `luxebots: routine ${r.id} (${this.title(r)}) posts its reports here.`;
    this.secrets.set(this.hook(r), await slack.connect(this.post, url, hello), { verified: true });
  }

  /** A paused routine runs only when asked (`runNow`). */
  setPaused(rid: string, paused: boolean): void {
    this.find(rid).paused = paused;
    this.save();
  }

  /** Run routine `rid` now -> whether it had something new to say (then it was reported). */
  runNow(rid: string): Promise<boolean> {
    return this.run(this.find(rid));
  }

  remove(rid: string): void {
    const r = this.find(rid);
    this.secrets.drop(this.hook(r));
    this.items.splice(this.items.indexOf(r), 1);
    this.save();
  }
}

/** A read-only git command's output in `repo`, or why there is none. */
async function gitOutput(repo: string, args: string[]): Promise<string> {
  const r = await gitRun(args, repo);
  return "out" in r ? r.out.toString("utf-8").trim() : r.why;
}

/** One feature in a report routine's facts: id · title · where it is · cost so far. */
function featureLine(f: Feature): string {
  const w = waitingGate(f);
  const where =
    w !== null
      ? `waiting for a human at the ${w[0]} gate${w[1] ? ` (task ${w[1]})` : ""}`
      : f.state === State.HALTED
        ? `halted: ${f.halted}`
        : f.state === State.DECLINED
          ? `declined: ${f.halted}`
          : String(f.state);
  return `- ${f.id} · ${title(f)} · ${where} · $${decimals(f.costUsd, 2)}`;
}
