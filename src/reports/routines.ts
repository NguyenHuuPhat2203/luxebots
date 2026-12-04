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
import { ALIASES, modelOf, newBrainRequest } from "../core/domain.ts";
import { text as checksText } from "../core/flow.ts";
import { home } from "../core/home.ts";
import { Secrets } from "../core/secrets.ts";
import type { RoutineKind, RoutineStatus } from "../core/wire.ts";
import * as slack from "../integrations/slack.ts";
import type { Memory } from "../memory/index.ts";
import type { Orchestrator } from "../orchestrator/service.ts";
import { type Feature, isOpen, State, title, waitingGate } from "../orchestrator/state.ts";
import type { Links } from "../orchestrator/store.ts";
import * as checks from "../repo/checks.ts";
import { gitRun } from "../repo/repo.ts";
import { Lock } from "../std/aio.ts";
import {
  dayMonthTime,
  errorText,
  fixed,
  hourMinute,
  isoDate,
  isoSeconds,
  type Json,
  readJson,
  ValueError,
} from "../std/compat.ts";

export const ROUTINES_CHAT = "web:routines"; // the lobby chat their reports go to
const USAGE =
  "usage: /routine (list) | /routine add <when> [sonnet|opus|haiku] <what to look at> |" +
  " /routine cleanup <when> [model] (dead code and stale docs become small gated features) |" +
  " /routine report <when> [model] [how to write it] (the work since its last run:" +
  " commits, changes, the AI team's features) | /routine news <when> [model] <topic> (looked" +
  " up on the web) | /routine memory <when> [model] (the memory's clean-up: stale, duplicate," +
  " unused facts; proposals you apply with /memory apply <n>) | /routine slack <id>" +
  " <webhook url>|off (its reports in a Slack channel" +
  " too) | /routine pause <id> | /routine resume <id> (a paused one runs only with run) |" +
  " /routine run <id> | /routine rm <id>. <when>: daily HH:MM | weekly mon..sun HH:MM" +
  " | every <N>m | every <N>h";
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const WHEN = new RegExp(
  `^(?:(?:daily|weekly (?:${DAYS.join("|")})) (?:[01]\\d|2[0-3]):[0-5]\\d|every [1-9]\\d*[mh])`,
);
const SHORTEST = 5; // minutes between two runs of an `every` routine: each run is a model call
const REMEMBER = 2000; // characters of the last report a run is shown
const OPEN = 3; // features of clean-up routines open at a time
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
const LISTED = 40; // lines of `git status` a report routine is handed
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
  last_run: string;
  /** what it last had to say */
  last_report: string;
  cost_usd: number;
  /** the clock skips it; `/routine run` still runs it */
  paused: boolean;
}

/** A routine with its defaults, in the order routines.json keeps its keys. */
function newRoutine(init: Pick<Routine, "id" | "when" | "prompt"> & Partial<Routine>): Routine {
  return {
    id: init.id,
    when: init.when,
    prompt: init.prompt,
    model: init.model ?? ALIASES.haiku,
    kind: init.kind ?? "custom",
    last_run: init.last_run ?? "",
    last_report: init.last_report ?? "",
    cost_usd: init.cost_usd ?? 0.0,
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

/** `<when> <rest>` -> [when, rest]. ValueError names what is accepted. */
export function splitWhen(arg: string): [string, string] {
  const m = WHEN.exec(arg);
  if (m === null || arg.slice(m[0].length, m[0].length + 1).trim() !== "") {
    throw new ValueError(USAGE);
  }
  const when = m[0];
  if (when.startsWith("every") && everyMs(when) < SHORTEST * 60_000) {
    throw new ValueError(`every: ${SHORTEST}m at least (each run is a model call)`);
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
    throw new ValueError(`Invalid isoformat string: '${text}'`);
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
    title: (r: Routine, repo: string) => string;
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
    this.secrets = opts.secrets ?? Secrets.in(home());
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
      slack: this.secrets.get(this.hook(r)) !== null,
      paused: r.paused,
      last_run: r.last_run,
      next_run: r.paused ? null : isoSeconds(nextRun(r.when, fromIso(r.last_run))),
      cost_usd: r.cost_usd,
    }));
  }

  /**
   * Called by the server's clock: run what is due. A failure is a note, and the
   * routine waits for its next time.
   */
  async tick(): Promise<void> {
    for (const r of [...this.items]) {
      if (!r.paused && due(r.when, fromIso(r.last_run), this.now())) {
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
      const last = r.last_run;
      const now = this.now();
      r.last_run = isoSeconds(now);
      this.save();
      const kind = r.kind;
      if (kind === "cleanup" && !this.orch.flowsOn) {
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
          const results = await checks.run(this.repo, declared);
          parts.push(
            `The repo's declared checks, run by the harness just now:\n${checksText(results)}`,
          );
        }
      }
      parts.push(
        r.last_report !== ""
          ? `Your last report, from ${last}:\n${r.last_report.slice(0, REMEMBER)}`
          : "This is your first run: there is no earlier report.",
      );
      const result = await this.brain.run(
        newBrainRequest({
          system_prompt: personaPrompt(k.persona),
          instruction: parts.filter((p) => p !== "").join("\n\n"),
          cwd: this.repo,
          model: r.model,
          effort: "low",
          tools: k.tools,
          output_schema: k.schema,
          max_calls: 25,
          max_budget_usd: 0.5,
          claude_code: k.claudeCode,
        }),
      );
      r.cost_usd += result.cost_usd;
      this.save();
      if (result.is_error) throw new Error(result.error || result.text);
      const out = (result.structured ?? {}) as Output; // the model's JSON, read once here
      if (!out.new) return false;
      r.last_report = out.report;
      const lines = [`routine ${r.id} · ${this.title(r)}`, out.report];
      if (graph !== undefined) {
        const shown = graph.cleanup.propose(out.proposals ?? []);
        if (shown.length > 0) lines.push(...shown, "/memory apply <n> applies one.");
      }
      if (kind === "cleanup") lines.push(...(await this.openFeatures(out.requests)));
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
          r.last_report !== "" ? fromIso(last) : new Date(now.getTime() - 24 * 3_600_000);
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
    const log = await show(this.repo, [
      "log",
      `--since=${isoSeconds(since)}`,
      "-n",
      "50",
      "--date=format:%d/%m %H:%M",
      "--format=%h %ad %an: %s",
    ]);
    let status = (await show(this.repo, ["status", "--short"])).split(/\r\n|[\n\r]/);
    if (status.length === 1 && status[0] === "") status = [];
    if (status.length > LISTED) {
      status = [...status.slice(0, LISTED), `... and ${status.length - LISTED} more`];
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
  private title(r: Routine): string {
    return KINDS[r.kind].title(r, this.repo);
  }

  /**
   * Each proposal starts a gated feature, `OPEN` of them open at most: the rest
   * wait for a later run instead of piling up at the gates.
   */
  private async openFeatures(requests: string[]): Promise<string[]> {
    const mine = this.links.features(ROUTINES_CHAT).map((fid) => this.orch.feature(fid));
    const room = OPEN - mine.filter(isOpen).length;
    const out: string[] = [];
    for (const request of requests.slice(0, Math.max(room, 0))) {
      const fid = await this.orch.startFeature(REQUEST + request, { chat: ROUTINES_CHAT });
      out.push(`→ feature ${fid} opened: ${request.slice(0, 120)}`);
    }
    const left = requests.length - out.length;
    if (left > 0) out.push(`(${left} more left for a later run: ${OPEN} of its features are open)`);
    return out;
  }

  private find(rid: string): Routine {
    const r = this.items.find((x) => x.id === rid);
    if (r === undefined) throw new ValueError(`no routine ${rid}: /routine lists them`);
    return r;
  }

  /**
   * `kind`: add (`arg` names what to look at), cleanup, report (how to write it, if
   * anything) or news (the topic).
   */
  private add(kind: RoutineKind, arg: string): string {
    if (kind === "cleanup" && !this.orch.flowsOn) throw new ValueError(CLEANUP_OFF);
    const [when, rest] = splitWhen(arg);
    const cut = rest.indexOf(" ");
    const first = cut < 0 ? rest : rest.slice(0, cut);
    const more = cut < 0 ? "" : rest.slice(cut + 1);
    const aliased = modelOf(first);
    const [model, prompt] = aliased === undefined ? ["", rest] : [aliased, more.trim()];
    const k = KINDS[kind];
    if ((k.fixed !== null && prompt !== "") || (k.asks && prompt === "")) {
      throw new ValueError(USAGE);
    }
    const r = newRoutine({
      id: randomBytes(2).toString("hex"),
      when,
      prompt: k.fixed ?? prompt,
      model: model || ALIASES.haiku,
      last_run: isoSeconds(this.now()), // its first run: the next time
      kind,
    });
    this.items.push(r);
    this.save();
    return `routine ${r.id} added: ${when}. /routine run ${r.id} runs it now.`;
  }

  /**
   * `/routine slack <id> <url>|off`. A test message first: a wrong URL is said now,
   * not at the next report.
   */
  private async slackTo(r: Routine, url: string): Promise<string> {
    if (url === "off") {
      this.secrets.drop(this.hook(r));
      return `routine ${r.id}: its reports go to the Routines chat only`;
    }
    const hello = `luxebots: routine ${r.id} (${this.title(r)}) posts its reports here.`;
    this.secrets.set(this.hook(r), await slack.connect(this.post, url, hello), { verified: true });
    return `routine ${r.id}: its reports also go to that Slack channel (a test message is there)`;
  }

  /** `/routine <arg>` -> the reply for the chat it was typed in. */
  async command(arg: string): Promise<string> {
    const text = arg.trim();
    const cut = text.indexOf(" ");
    const sub = cut < 0 ? text : text.slice(0, cut);
    const rest = cut < 0 ? "" : text.slice(cut + 1);
    switch (sub) {
      case "":
        if (this.items.length === 0) return `no routines yet. ${USAGE}`;
        return this.items
          .map(
            (r) =>
              `${r.id} · ${r.when} · ${r.model}${this.secrets.get(this.hook(r)) !== null ? " · slack" : ""}${r.paused ? " · paused" : ""}` +
              ` · last run ${r.last_run.slice(0, 16).replace("T", " ")} · $${fixed(r.cost_usd, 3)}` +
              ` · ${this.title(r)}`,
          )
          .join("\n");
      case "add":
        return this.add("custom", rest.trim());
      case "cleanup":
      case "report":
      case "news":
      case "memory":
        return this.add(sub, rest.trim());
      case "slack": {
        const t = rest.trim();
        const i = t.indexOf(" ");
        const rid = i < 0 ? t : t.slice(0, i);
        const url = i < 0 ? "" : t.slice(i + 1);
        return this.slackTo(this.find(rid), url.trim());
      }
      case "pause":
      case "resume": {
        const r = this.find(rest.trim());
        r.paused = sub === "pause";
        this.save();
        return r.paused
          ? `routine ${r.id} paused: it runs only with /routine run until /routine resume ${r.id}`
          : `routine ${r.id} resumed`;
      }
      case "run": {
        const r = this.find(rest.trim());
        const isNew = await this.run(r);
        return `routine ${r.id}: ${isNew ? "reported in the Routines chat" : "nothing new"}`;
      }
      case "rm":
        this.secrets.drop(this.hook(this.find(rest.trim())));
        this.items.splice(this.items.indexOf(this.find(rest.trim())), 1);
        this.save();
        return `routine ${rest.trim()} removed`;
      default:
        return USAGE;
    }
  }
}

/** A read-only git command's output in `repo`, or why there is none. */
async function show(repo: string, args: string[]): Promise<string> {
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
          ? `declined at the done gate: ${f.halted}`
          : String(f.state);
  return `- ${f.id} · ${title(f)} · ${where} · $${fixed(f.cost_usd, 2)}`;
}
