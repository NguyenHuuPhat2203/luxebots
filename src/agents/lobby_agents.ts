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
  EFFORTS,
  type Effort,
  KEBAB_CASE_NAME,
  newHarnessTool,
  newSubagent,
  Role,
} from "../core/domain.ts";
import type { ObjectionWeight, WatchSeverity } from "../core/wire.ts";
import { textOf } from "../std/text.ts";
import {
  Agent,
  type AgentOptions,
  promptFor,
  READ_TOOLS,
  SPEND_LIMITS,
  schema,
  WEB_TOOLS,
  WRITE_TOOLS,
} from "./agents.ts";
import { mismatch, recordListAt, recordOf, textAt, textOrEmptyAt } from "./model_output.ts";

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

function stringArg(args: Record<string, unknown>, key: string): string {
  return args[key] === undefined ? "" : textOf(args[key]);
}

export function skillWriter(
  repo: string,
  saved?: ((name: string, about: string) => void) | null,
): HarnessTool {
  const fileOf = (args: Record<string, unknown>): string | null => {
    const name = stringArg(args, "name");
    return KEBAB_CASE_NAME.test(name)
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

type NamedAgentOptions = AgentOptions & { name: string; prompt: string };

abstract class TextAgent extends Agent<string> {
  parse(result: BrainResult): string {
    return result.text;
  }
}

interface DeveloperOptions extends AgentOptions {
  skillsIn?: string | null;
  saved?: ((name: string, about: string) => void) | null;
  analysis?: boolean;
}

export class DeveloperAgent extends TextAgent {
  constructor(brain: Brain, sessions: SessionStore, options: DeveloperOptions = {}) {
    const { skillsIn, saved, analysis = false, ...wiring } = options;
    const crew = analysis ? [] : (options.subagents ?? CREW);
    const delegation = analysis ? [] : ["Agent", "SendMessage"];
    const skills = skillsIn ? [skillWriter(skillsIn, saved)] : [];
    super(brain, sessions, Role.SOFTWARE_ENGINEER, {
      ...wiring,
      name: "developer",
      prompt: promptFor(analysis ? "analyst" : "developer"),
      maxCalls: options.maxCalls ?? SPEND_LIMITS.developer.maxCalls,
      tools: [...WRITE_TOOLS, "Bash", ...WEB_TOOLS, ...delegation],
      subagents: crew,
      afterEdits: crew.map((subagent) => subagent.name),
      functions: [...skills, ...(options.functions ?? [])],
    });
  }
}

export class AsideAgent extends TextAgent {
  protected override readonly stateless = true;

  constructor(brain: Brain, sessions: SessionStore, options: AgentOptions = {}) {
    super(brain, sessions, null, {
      ...options,
      name: "aside",
      prompt: promptFor("aside"),
      tools: READ_TOOLS,
      subagents: [],
      functions: [],
    });
  }
}

export class DeskAgent extends TextAgent {
  protected override readonly claudeCode = false;

  constructor(brain: Brain, sessions: SessionStore, options: NamedAgentOptions) {
    super(brain, sessions, null, {
      ...options,
      session: `department:${options.name}`,
      ...SPEND_LIMITS.desk,
      tools: [],
    });
  }
}

export class DepartmentAgent extends TextAgent {
  constructor(brain: Brain, sessions: SessionStore, options: NamedAgentOptions) {
    super(brain, sessions, null, {
      ...options,
      session: `department:${options.name}`,
      tools: [...READ_TOOLS, "Agent"],
      maxCalls: options.maxCalls ?? SPEND_LIMITS.department.maxCalls,
      maxBudgetUsd: options.maxBudgetUsd ?? SPEND_LIMITS.department.maxBudgetUsd,
      subagents: [],
    });
  }
}

const ROUTER_FLOWS = ["none", "start", "decide"] as const;
export type RouterFlow = (typeof ROUTER_FLOWS)[number];
const ROUTER_EFFORTS = EFFORTS.slice(0, 3);

export interface RoutingDecision {
  readonly department: string;
  readonly model: string;
  readonly effort: Effort;
  readonly flow: RouterFlow;
  readonly featureId: string;
  readonly approved: boolean;
  readonly reason: string;
}

export function newRouterVerdict(
  init: Pick<RoutingDecision, "department" | "model" | "effort"> & Partial<RoutingDecision>,
): RoutingDecision {
  return { flow: "none", featureId: "", approved: false, reason: "", ...init };
}

type RouterOptions = Pick<AgentOptions, "name" | "prompt"> & {
  departments: ReadonlyMap<string, string>;
  waiting?: ReadonlyMap<string, string>;
  open?: ReadonlyMap<string, string>;
};

function describeMap(entries: ReadonlyMap<string, string>): string {
  return [...entries].map(([key, about]) => `${key} (${about})`).join("; ") || "none";
}

export class RouterAgent extends Agent<RoutingDecision> {
  protected override readonly liveText = false;
  protected override readonly rules: string;
  protected override readonly claudeCode = false;
  protected override readonly stateless = true;
  protected override readonly outputSchema = schema({
    department: { type: "string" },
    model: { type: "string", enum: [...ALIASES].sort() },
    effort: { type: "string", enum: ROUTER_EFFORTS },
    flow: { type: "string", enum: ROUTER_FLOWS },
    featureId: { type: "string" },
    approved: { type: "boolean" },
    reason: { type: "string" },
  });
  private readonly departments: ReadonlyMap<string, string>;
  private readonly waiting: ReadonlyMap<string, string>;

  constructor(brain: Brain, sessions: SessionStore, options: RouterOptions) {
    const { name, prompt } = options;
    super(brain, sessions, Role.ROUTER, { name, prompt, ...SPEND_LIMITS.router, tools: [] });
    this.departments = options.departments;
    this.waiting = options.waiting ?? new Map();
    const departmentList = [...options.departments]
      .map(([key, about]) => `${key}: ${about}`)
      .join("; ");
    this.rules =
      ` Departments: ${departmentList}.` +
      ` Features waiting at a gate, latest first: ${describeMap(this.waiting)}.` +
      ` Features still open in this chat: ${describeMap(options.open ?? new Map())}.`;
  }

  private fallbackDepartment(): string {
    const first = this.departments.keys().next();
    if (first.done) throw new Error("no departments");
    return first.value;
  }

  private departmentOf(named: string): string {
    return this.departments.has(named) ? named : this.fallbackDepartment();
  }

  private flowOf(named: string): RouterFlow {
    const flow = ROUTER_FLOWS.find((known) => known === named) ?? "none";
    return flow === "decide" && this.waiting.size === 0 ? "none" : flow;
  }

  parse(result: BrainResult): RoutingDecision {
    const verdict = recordOf(result.structured, "the verdict");
    const model = asAlias(verdict.model);
    if (model === undefined) throw mismatch(`model ${String(verdict.model)} is not an alias`);
    const flow = this.flowOf(textAt(verdict, "flow"));
    const featureId = textOrEmptyAt(verdict, "featureId");
    return newRouterVerdict({
      department: this.departmentOf(textAt(verdict, "department")),
      model,
      effort: asEffort(verdict.effort) ?? DEFAULT_EFFORT,
      flow,
      featureId: flow === "decide" && this.waiting.has(featureId) ? featureId : "",
      approved: verdict.approved === true,
      reason: textOrEmptyAt(verdict, "reason"),
    });
  }
}

export interface WatchdogVerdict {
  readonly severity: "none" | WatchSeverity;
  readonly note: string;
}

const SEVERITIES = ["none", "nit", "concern", "blocker"] as const;

export class WatchdogAgent extends Agent<WatchdogVerdict> {
  protected override readonly liveText = false;
  protected override readonly claudeCode = false;
  protected override readonly outputSchema = schema({
    severity: { type: "string", enum: [...SEVERITIES] },
    note: { type: "string" },
  });

  constructor(brain: Brain, sessions: SessionStore, options: Pick<AgentOptions, "seat"> = {}) {
    super(brain, sessions, null, {
      ...options,
      name: "watchdog",
      prompt: promptFor("watchdog"),
      ...SPEND_LIMITS.watchdog,
      tools: [],
    });
  }

  parse(result: BrainResult): WatchdogVerdict {
    const answer = result.structured as Partial<Record<keyof WatchdogVerdict, unknown>> | null;
    const severity = SEVERITIES.find((known) => known === answer?.severity) ?? "none";
    const note = typeof answer?.note === "string" ? answer.note.trim() : "";
    return { severity, note };
  }
}

export class AnswerCheckAgent extends Agent<string> {
  protected override readonly liveText = false;
  protected override readonly claudeCode = false;
  protected override readonly stateless = true;
  protected override readonly outputSchema = schema({ wrong: { type: "string" } });

  constructor(brain: Brain, sessions: SessionStore) {
    super(brain, sessions, null, {
      name: "answer-check",
      prompt: promptFor("answer-check"),
      ...SPEND_LIMITS.answerCheck,
      tools: [],
    });
  }

  parse(result: BrainResult): string {
    const wrong = (result.structured as { wrong?: unknown } | null)?.wrong;
    return typeof wrong === "string" ? wrong.trim() : "";
  }
}

export interface ReviewVerdict {
  readonly objections: readonly { readonly weight: ObjectionWeight; readonly text: string }[];
  readonly checked: string;
}

const WEIGHTS: readonly ObjectionWeight[] = ["blocks", "weakens"];

export class MethodReviewAgent extends Agent<ReviewVerdict> {
  protected override readonly outputSchema = schema({
    objections: {
      type: "array",
      items: schema({
        weight: { type: "string", enum: [...WEIGHTS] },
        text: { type: "string" },
      }),
    },
    checked: { type: "string" },
  });

  constructor(brain: Brain, sessions: SessionStore, options: AgentOptions = {}) {
    super(brain, sessions, null, {
      ...options,
      name: "method-review",
      prompt: promptFor("method-review"),
      maxCalls: SPEND_LIMITS.developer.maxCalls,
      tools: [...WRITE_TOOLS, "Bash"],
      subagents: [],
      functions: [],
    });
  }

  parse(result: BrainResult): ReviewVerdict {
    const answer = recordOf(result.structured, "the review");
    const objections = recordListAt(answer, "objections").map((objection) => {
      const weight = WEIGHTS.find((known) => known === objection.weight);
      if (weight === undefined) throw mismatch(`weight ${String(objection.weight)} is not known`);
      return { weight, text: textAt(objection, "text").trim() };
    });
    return { objections, checked: textOrEmptyAt(answer, "checked").trim() };
  }
}
