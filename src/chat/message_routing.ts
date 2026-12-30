import { newRouterVerdict, RouterAgent, type RoutingDecision } from "../agents/lobby_agents.ts";
import { IT_DEPARTMENT, type Roster } from "../agents/roster.ts";
import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import {
  AUTO,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  type Effort,
  newAgentTask,
  Role,
  type TraceEvent,
} from "../core/domain.ts";
import type { Settings } from "../core/settings.ts";
import { DESK, DESK_FOR } from "../mail/inbox.ts";
import { isAbort } from "../std/aio.ts";
import { CHEAP_RUN } from "./seats.ts";

export type ChatTraceListener = (chat: string, role: string, event: TraceEvent) => void;

export type Mode = "one" | "analysis" | "team";

export interface ModelPick {
  readonly model: string | null;
  readonly effort: Effort | typeof AUTO | null;
}

export interface RunChoice {
  readonly model: string;
  readonly effort: Effort;
}

export function runOfRole(
  settings: Pick<Settings, "role">,
  role: string,
  fallback: RunChoice,
): RunChoice {
  const override = settings.role(role);
  return {
    model: override.model || fallback.model,
    effort: override.effort || fallback.effort,
  };
}

export function resolveRun(pick: ModelPick, route: RoutingDecision): RunChoice {
  const isAutoModel = pick.model === AUTO;
  const effort = pick.effort ?? (isAutoModel ? AUTO : DEFAULT_EFFORT);
  return {
    model: isAutoModel ? route.model : (pick.model ?? DEFAULT_MODEL),
    effort: effort === AUTO ? route.effort : effort,
  };
}

export type Destination<Desk> =
  | "ask_only"
  | "decide"
  | { desk: Desk }
  | "department"
  | "start"
  | "developer";

export interface RoutingContext {
  readonly readonly: boolean;
  readonly remote: boolean;
  readonly flows: boolean;
}

export function destinationOf<Desk>(
  route: RoutingDecision,
  desk: Desk | null,
  { readonly, remote, flows }: RoutingContext,
): Destination<Desk> {
  const flow =
    flows && (route.department === IT_DEPARTMENT || route.flow === "decide") ? route.flow : "none";
  if (flow !== "none" && readonly && (flow === "start" || !remote)) return "ask_only";
  if (flow === "decide") return "decide";
  if (route.department === DESK && desk !== null) return { desk };
  if (route.department !== IT_DEPARTMENT) return "department";
  return flow === "start" ? "start" : "developer";
}

export function routeForMode(route: RoutingDecision, mode: Mode | null): RoutingDecision {
  if (mode === "team") return { ...route, department: IT_DEPARTMENT, flow: "start" };
  if (mode === "analysis") return { ...route, department: IT_DEPARTMENT, flow: "none" };
  return mode === "one" && route.flow === "start" ? { ...route, flow: "none" } : route;
}

export interface RouterStakes {
  readonly pick: ModelPick;
  readonly mode: Mode | null;
  readonly flows: boolean;
  readonly hasWaitingGate: boolean;
  readonly hasDepartments: boolean;
  readonly hasDesk: boolean;
}

export function canRouterChangeOutcome(stakes: RouterStakes): boolean {
  const { pick, mode, flows, hasWaitingGate, hasDepartments, hasDesk } = stakes;
  if (pick.model === AUTO || pick.effort === AUTO) return true;
  if (mode === "team" || mode === "analysis") return false;
  if (hasDepartments || hasDesk) return true;
  return flows && (mode === null || hasWaitingGate);
}

const developerRoute = (): RoutingDecision =>
  newRouterVerdict({ department: IT_DEPARTMENT, model: DEFAULT_MODEL, effort: DEFAULT_EFFORT });

export interface RoutingRequest {
  readonly text: string;
  readonly chat: string;
  readonly pick: ModelPick;
  readonly mode: Mode | null;
  readonly flows: boolean;
  readonly waiting: ReadonlyMap<string, string>;
  readonly open: ReadonlyMap<string, string>;
  readonly hasDesk: boolean;
}

export interface MessageRouterDependencies {
  readonly brain: Brain;
  readonly sessions: SessionStore;
  readonly settings: Pick<Settings, "role">;
  readonly roster: Pick<Roster, "departments" | "persona">;
  readonly cwd: string;
  readonly onTrace: ChatTraceListener | null;
}

export class MessageRouter {
  private readonly dependencies: MessageRouterDependencies;

  constructor(dependencies: MessageRouterDependencies) {
    this.dependencies = dependencies;
  }

  async route(request: RoutingRequest, signal: AbortSignal): Promise<RoutingDecision> {
    return routeForMode(await this.verdictFor(request, signal), request.mode);
  }

  private async verdictFor(request: RoutingRequest, signal: AbortSignal): Promise<RoutingDecision> {
    if (request.text.trim() === "") return developerRoute();
    const departments = this.dependencies.roster.departments();
    const isNeeded = canRouterChangeOutcome({
      pick: request.pick,
      mode: request.mode,
      flows: request.flows,
      hasWaitingGate: request.waiting.size > 0,
      hasDepartments: [...departments.keys()].some((name) => name !== IT_DEPARTMENT),
      hasDesk: request.hasDesk,
    });
    if (!isNeeded) return developerRoute();
    if (request.hasDesk) departments.set(DESK, DESK_FOR);
    return this.askRouter(request, departments, signal);
  }

  private async askRouter(
    { text, chat, waiting, open }: RoutingRequest,
    departments: Map<string, string>,
    signal: AbortSignal,
  ): Promise<RoutingDecision> {
    const { brain, sessions, settings, roster, cwd, onTrace } = this.dependencies;
    const task = newAgentTask({
      channel: "",
      instruction: text,
      cwd,
      ...runOfRole(settings, String(Role.ROUTER), CHEAP_RUN),
    });
    const { name, prompt } = roster.persona(Role.ROUTER);
    const router = new RouterAgent(brain, sessions, {
      departments,
      waiting: new Map(waiting),
      open: new Map(open),
      name,
      prompt,
    });
    const trace = (event: TraceEvent): void => {
      if (event.kind === "rate_limit") onTrace?.(chat, Role.ROUTER, event);
    };
    try {
      const { output } = await router.run(task, trace, signal);
      return output;
    } catch (error) {
      if (isAbort(error)) throw error;
      return developerRoute();
    }
  }
}
