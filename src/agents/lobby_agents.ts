/**
 * The agents behind the lobby: the developer (the one writer of a chat) with its crew and its
 * `save_skill` tool, the aside (`/btw`), a department and the inbox's desk (free text out), the
 * router (front desk: picks the department) and the watchdog (reads a stretch of the developer's
 * turn and says whether to speak). Kinds of `Agent` (Template Method) that no feature uses.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import type { BrainResult, HarnessTool, Subagent } from "../core/domain.ts";
import {
  ALIASES,
  asAlias,
  asEffort,
  DEFAULT_EFFORT,
  type Effort,
  newHarnessTool,
  newSubagent,
  Role,
} from "../core/domain.ts";
import type { WatchSeverity } from "../core/wire.ts";
import { MissingKeyError, textOf } from "../std/compat.ts";
import {
  Agent,
  type AgentOptions,
  promptFor,
  READ_TOOLS,
  schema,
  WEB_TOOLS,
  WRITE_TOOLS,
} from "./agents.ts";

/**
 * The developer's crew: they contribute judgment, the developer alone writes source (Devin's
 * coder/reviewer loop). The SDK starts each subagent on a clean context.
 */
export const CREW: readonly Subagent[] = [
  newSubagent({
    name: "review",
    description:
      "Reviewer with a clean context. Use proactively after every change, together with" +
      " test: give it the changed files and what the change must do. Reads only; returns" +
      " the bugs the change introduced.",
    prompt: promptFor("review"),
  }),
  newSubagent({
    name: "test",
    description:
      "Test writer. Use proactively after every change, together with review: give it the" +
      " changed files and the behaviour to cover. Edits test files only.",
    prompt: promptFor("test"),
    tools: WRITE_TOOLS,
  }),
];

const SAVED_SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** `str(args.get(key, ""))` for what a model sends. */
const stringArg = (args: Record<string, unknown>, key: string): string =>
  args[key] === undefined ? "" : textOf(args[key]);

/**
 * `save_skill`: writes `<repo>/.claude/skills/<name>/SKILL.md`. Claude Code asks before
 * any write under `.claude/` and a run has nobody to ask, so its own file tools are
 * refused there; this is the one write into that folder an agent can make. It is a write like
 * a file tool's (`writes`: the chat's change holds the file, and a Reject takes it back) of
 * something every later session reads (`keeps`). `saved(name, description)` is told after each
 * save, so the memory can keep a fact about it.
 */
export function skillWriter(
  repo: string,
  saved?: ((name: string, about: string) => void) | null,
): HarnessTool {
  /** The file a call would write; null when its name is not one. */
  const fileOf = (args: Record<string, unknown>): string | null => {
    const name = stringArg(args, "name");
    return SAVED_SKILL_NAME.test(name)
      ? path.join(repo, ".claude", "skills", name, "SKILL.md")
      : null;
  };

  async function save(args: Record<string, unknown>): Promise<string> {
    const name = stringArg(args, "name");
    const about = stringArg(args, "description").split(/\s+/).filter(Boolean).join(" ");
    const body = stringArg(args, "body").trim();
    const file = fileOf(args);
    if (file === null || !about || !body) {
      return "error: name is lowercase-kebab-case; description and body are not empty";
    }
    mkdirSync(path.dirname(file), { recursive: true });
    const head = `---\nname: ${name}\ndescription: ${JSON.stringify(about)}\n---`;
    writeFileSync(file, `${head}\n\n${body}\n`, "utf-8");
    if (saved) saved(name, about);
    return `saved .claude/skills/${name}/SKILL.md`;
  }

  return newHarnessTool({
    name: "save_skill",
    description:
      "Save a skill of this repo (.claude/skills/<name>/SKILL.md), replacing it if it" +
      " exists. Call it only after the human confirmed the draft you showed them.",
    schema: schema({
      name: { type: "string", description: "lowercase-kebab-case folder name" },
      description: { type: "string", description: "one sentence: when to use it" },
      body: { type: "string", description: "the procedure, markdown, no frontmatter" },
    }),
    handler: save,
    writes: fileOf,
    keeps: true,
  });
}

/** An agent whose answer is its text: the developer, a department, the inbox's desk. */
abstract class TextAgent extends Agent<string> {
  parse(result: BrainResult): string {
    return result.text;
  }
}

/** The developer's options beyond `AgentOptions`. */
interface DeveloperOptions extends AgentOptions {
  /** the repo it may save skills to (`skillWriter`) */
  skillsIn?: string | null;
  /** told after each skill is saved */
  saved?: ((name: string, about: string) => void) | null;
  /** it works as a data analyst: another persona, and alone */
  analysis?: boolean;
}

/**
 * The one writer behind the lobby (Cursor / Claude Code / Devin shape): answers or edits
 * the repo itself, review and test as its subagents. Free text out, no feature. It is the
 * team's software engineer in a chat: that role's `/settings` entry, trace label and session
 * are its own, with the `developer` persona, or in an analysis task the `analyst` one: no crew then,
 * since what it leaves is numbers and figures, not code to review.
 */
export class DeveloperAgent extends TextAgent {
  constructor(brain: Brain, sessions: SessionStore, opts: DeveloperOptions = {}) {
    const { skillsIn, saved, analysis = false, ...wiring } = opts;
    const crew = analysis ? [] : (opts.subagents ?? CREW);
    super(brain, sessions, Role.SOFTWARE_ENGINEER, {
      ...wiring,
      name: "developer",
      prompt: promptFor(analysis ? "analyst" : "developer"),
      maxCalls: opts.maxCalls ?? 60,
      // the web through Claude Code's own tools, never the shell; the flow's coders have neither
      tools: [...WRITE_TOOLS, "Bash", ...WEB_TOOLS, ...(analysis ? [] : ["Agent", "SendMessage"])],
      subagents: crew,
      // each of its subagents, once it changed a file (Stop hook)
      afterEdits: crew.map((s) => s.name),
      functions: [...(skillsIn ? [skillWriter(skillsIn, saved)] : []), ...(opts.functions ?? [])],
    });
  }
}

/**
 * Answers a side question about a chat (`/btw`): it reads the repo and writes, runs and keeps
 * nothing. It is stateless: given a `copy` of the developer's session it asks a copy of it, and the
 * conversation it leaves is thrown away, so the developer never sees the question or the answer.
 */
export class AsideAgent extends TextAgent {
  protected override readonly stateless = true;

  constructor(brain: Brain, sessions: SessionStore, opts: AgentOptions = {}) {
    super(brain, sessions, null, {
      ...opts,
      name: "aside",
      prompt: promptFor("aside"),
      tools: READ_TOOLS,
      subagents: [],
      functions: [],
    });
  }
}

/**
 * Answers in a chat with only the tools it is handed: no file, no shell, no repo
 * settings, so what it reads can do no harm through it. The inbox's agent: its reading is
 * mail, text from outside the team.
 */
export class DeskAgent extends TextAgent {
  protected override readonly claudeCode = false;

  constructor(
    brain: Brain,
    sessions: SessionStore,
    opts: AgentOptions & { name: string; prompt: string },
  ) {
    super(brain, sessions, null, {
      ...opts,
      session: `department:${opts.name}`,
      maxCalls: 20,
      maxBudgetUsd: 1.0,
      tools: [],
    });
  }
}

/**
 * A custom department (a roster folder: persona and nothing else): free text out, the read
 * tools and the Agent tool, in its own session per chat. It has no team of its own.
 */
export class DepartmentAgent extends TextAgent {
  constructor(
    brain: Brain,
    sessions: SessionStore,
    opts: AgentOptions & { name: string; prompt: string },
  ) {
    super(brain, sessions, null, {
      ...opts,
      session: `department:${opts.name}`,
      tools: [...READ_TOOLS, "Agent"],
      maxCalls: opts.maxCalls ?? 40,
      maxBudgetUsd: opts.maxBudgetUsd ?? 2.0,
      subagents: [],
    });
  }
}

/**
 * The router's verdict on one message: which department, how much model/effort, and
 * whether it starts the gated flow (`flow="start"`) or answers a waiting gate
 * (`flow="decide"`: `feature_id`, `approved`, `reason` = what the human wants changed).
 */
export interface RoutingDecision {
  readonly department: string;
  readonly model: string;
  readonly effort: Effort;
  readonly flow: string;
  readonly featureId: string;
  readonly approved: boolean;
  readonly reason: string;
}

export function newRouterVerdict(
  init: Pick<RoutingDecision, "department" | "model" | "effort"> & Partial<RoutingDecision>,
): RoutingDecision {
  return { flow: "none", featureId: "", approved: false, reason: "", ...init };
}

/** What the router's schema below makes the model send. */
interface RouteOut {
  department: string;
  model: string;
  effort: string;
  flow: string;
  featureId: string;
  approved: boolean;
  reason: string;
}

/**
 * Input router, not a team member: a cheap stateless classification call that picks
 * the department and how much model/effort the message deserves, and spots a big
 * feature or an answer to a gate. Says nothing itself.
 */
export class RouterAgent extends Agent<RoutingDecision> {
  // a classifier: no Claude Code prompt, no repo settings
  protected override readonly rules: string; // set from the live lists in the constructor
  protected override readonly claudeCode = false;
  protected override readonly stateless = true;
  protected override readonly outputSchema = schema({
    department: { type: "string" },
    model: { type: "string", enum: [...ALIASES].sort() },
    effort: { type: "string", enum: ["low", "medium", "high"] }, // more is a human's pick
    flow: { type: "string", enum: ["none", "start", "decide"] },
    featureId: { type: "string" },
    approved: { type: "boolean" },
    reason: { type: "string" },
  });
  private readonly departments: ReadonlyMap<string, string>;
  private readonly waiting: ReadonlyMap<string, string>;

  /**
   * `waiting` = this chat's features waiting on a human, latest gate first:
   * id -> 'gate <g>: <request>'; `open` = its unfinished ones: id -> '<state>: ...'.
   * Maps, not objects: a feature id can be all digits, and an object would reorder it.
   * `name` and `prompt`: its persona in the roster (a copied `router`), else the built-in one.
   */
  constructor(
    brain: Brain,
    sessions: SessionStore,
    opts: Pick<AgentOptions, "name" | "prompt"> & {
      departments: ReadonlyMap<string, string>;
      waiting?: ReadonlyMap<string, string>;
      open?: ReadonlyMap<string, string>;
    },
  ) {
    const { name, prompt } = opts;
    super(brain, sessions, Role.ROUTER, {
      name,
      prompt,
      maxCalls: 1,
      maxBudgetUsd: 0.1,
      tools: [],
    });
    this.departments = opts.departments;
    this.waiting = opts.waiting ?? new Map();
    const list = (m: ReadonlyMap<string, string>) =>
      [...m].map(([k, v]) => `${k} (${v})`).join("; ") || "none";
    const depts = [...opts.departments].map(([k, v]) => `${k}: ${v}`).join("; ");
    this.rules =
      ` Departments: ${depts}.` +
      ` Features waiting at a gate, latest first: ${list(this.waiting)}.` +
      ` Features still open in this chat: ${list(opts.open ?? new Map())}.`;
  }

  parse(result: BrainResult): RoutingDecision {
    const d = result.structured as RouteOut;
    let department: string = d.department;
    if (!this.departments.has(department)) {
      // unknown name: the first (IT)
      const first = this.departments.keys().next();
      if (first.done) throw new Error("no departments");
      department = first.value;
    }
    let flow = d.flow;
    const fid = d.featureId;
    if (flow === "decide" && this.waiting.size === 0) flow = "none"; // nothing waits: an ordinary message
    const model = asAlias(d.model);
    if (model === undefined) throw new MissingKeyError(`'${d.model}'`);
    // A misread id stays empty: the lobby asks which gate instead of guessing one.
    return newRouterVerdict({
      department,
      model,
      effort: asEffort(d.effort) ?? DEFAULT_EFFORT,
      flow,
      featureId: flow === "decide" && this.waiting.has(fid) ? fid : "",
      approved: d.approved,
      reason: d.reason,
    });
  }
}

/** What the watchdog says of a stretch of the developer's turn: `none` (the usual answer) or a `note` of some severity. */
export interface Verdict {
  readonly severity: "none" | WatchSeverity;
  readonly note: string;
}

const SEVERITIES = ["none", "nit", "concern", "blocker"] as const;

/**
 * Reads what the chat's developer did since its last look and judges it: no tools, no repo
 * settings (it works on an untrusted repo's turn too), one call, in a session of its own per
 * chat. Its words are the watchdog's; the lobby decides who hears them.
 */
export class WatchdogAgent extends Agent<Verdict> {
  protected override readonly claudeCode = false;
  protected override readonly outputSchema = schema({
    severity: { type: "string", enum: [...SEVERITIES] },
    note: { type: "string" },
  });

  /** `seat`: whose turn it watches when not the owner's (its conversation is that seat's own). */
  constructor(brain: Brain, sessions: SessionStore, opts: Pick<AgentOptions, "seat"> = {}) {
    super(brain, sessions, null, {
      ...opts,
      name: "watchdog",
      prompt: promptFor("watchdog"),
      maxCalls: 1,
      maxBudgetUsd: 0.05,
      tools: [],
    });
  }

  parse(result: BrainResult): Verdict {
    const d = result.structured as Partial<Record<keyof Verdict, unknown>> | null;
    const severity = SEVERITIES.find((s) => s === d?.severity) ?? "none";
    return { severity, note: typeof d?.note === "string" ? d.note.trim() : "" };
  }
}

/** Holds an analyst's answer against what its commands printed; what does not agree, "" when all does. No tools, no memory of the last look. */
export class AnswerCheckAgent extends Agent<string> {
  protected override readonly claudeCode = false;
  protected override readonly stateless = true;
  protected override readonly outputSchema = schema({ wrong: { type: "string" } });

  constructor(brain: Brain, sessions: SessionStore) {
    super(brain, sessions, null, {
      name: "answer-check",
      prompt: promptFor("answer-check"),
      maxCalls: 1,
      maxBudgetUsd: 0.1,
      tools: [],
    });
  }

  parse(result: BrainResult): string {
    const wrong = (result.structured as { wrong?: unknown } | null)?.wrong;
    return typeof wrong === "string" ? wrong.trim() : "";
  }
}
