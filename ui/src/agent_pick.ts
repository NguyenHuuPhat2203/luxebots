import type { ChatListing, Mode, SingleAgent, SquadKind } from "../../src/core/wire.ts";
import { roleName } from "./format.ts";
import type { TaskLocation } from "./types.ts";

export type AgentCard = {
  readonly agent: SingleAgent;
  readonly about: string;
  readonly changesFiles: boolean;
};

export const AGENT_CARDS: readonly AgentCard[] = [
  {
    agent: "software-engineer",
    about: "Builds and fixes code. Today's One agent.",
    changesFiles: true,
  },
  {
    agent: "analyst",
    about: "Reads your data, computes, draws charts. Today's Analysis.",
    changesFiles: true,
  },
  {
    agent: "ai-engineer",
    about: "Models, prompts, training runs and their evaluation.",
    changesFiles: true,
  },
  { agent: "ui-engineer", about: "Screens, components and how they feel.", changesFiles: true },
  {
    agent: "quality-assurance",
    about: "Tries the app, finds the gap between what was asked and what it does.",
    changesFiles: false,
  },
  {
    agent: "devops-engineer",
    about: "Reads for security and what breaks in production.",
    changesFiles: false,
  },
  {
    agent: "tech-lead",
    about: "Plans the work and names the risks before anyone codes.",
    changesFiles: false,
  },
  {
    agent: "business-analyst",
    about: "Turns a wish into requirements you can sign.",
    changesFiles: false,
  },
];

export type SquadCard = {
  readonly squad: SquadKind;
  readonly name: string;
  readonly icon: "code-xml" | "chart-line";
  readonly about: string;
};

export const SQUAD_CARDS: readonly SquadCard[] = [
  {
    squad: "software",
    name: "Software",
    icon: "code-xml",
    about: "Requirements, plan, code, QA, security. You sign each step.",
  },
  {
    squad: "research",
    name: "Research",
    icon: "chart-line",
    about: "Question, plan, experiments, method review, report. You sign each step.",
  },
];

export type TaskPick = {
  readonly isSquad: boolean;
  readonly agent: SingleAgent;
  readonly squad: SquadKind;
};

export type StoredPick = { readonly mode: string; readonly agent: string; readonly squad: string };

export function taskPickOf({ mode, agent, squad }: StoredPick): TaskPick {
  const known = AGENT_CARDS.find((card) => card.agent === agent)?.agent;
  return {
    isSquad: mode === "team",
    agent: known ?? (mode === "analysis" ? "analyst" : "software-engineer"),
    squad: squad === "research" ? "research" : "software",
  };
}

export const changesFiles = (agent: SingleAgent): boolean =>
  AGENT_CARDS.some((card) => card.agent === agent && card.changesFiles);

export const isPlaceable = (pick: TaskPick): boolean =>
  !pick.isSquad && pick.agent !== "analyst" && changesFiles(pick.agent);

export type StartBody = {
  mode?: Mode;
  agent?: SingleAgent;
  squad?: SquadKind;
  place?: TaskLocation;
};

export function startBody(pick: TaskPick, place: TaskLocation): StartBody {
  if (pick.isSquad) return { mode: "team", squad: pick.squad };
  if (pick.agent === "analyst") return { mode: "analysis" };
  return {
    mode: "one",
    ...(pick.agent !== "software-engineer" && { agent: pick.agent }),
    ...(isPlaceable(pick) && { place }),
  };
}

export function greetingOf({ isSquad, agent, squad }: TaskPick): string {
  if (isSquad) {
    return squad === "research" ? "What should we find out" : "What should we build";
  }
  const isLooking = agent === "analyst" || !changesFiles(agent);
  return isLooking ? "What should we look into" : "What should we build";
}

export function isAtWork({ isSquad, agent, squad }: TaskPick, face: SingleAgent): boolean {
  if (!isSquad) return face === agent;
  return squad === "research" || face !== "analyst";
}

export function placeholderOf({ isSquad, agent, squad }: TaskPick): string {
  if (isSquad) {
    return squad === "research" ? "Describe what you want to know" : "Describe a fix or a feature";
  }
  if (agent === "analyst") return "Ask about your data, or name a file to look into";
  if (!changesFiles(agent)) return "Ask about your project, or name what to look at";
  return "Describe a fix or a feature";
}

export const singleName = (agent: SingleAgent): string => `Single · ${roleName(agent)}`;

export const agentOfChat = (
  chat: Pick<ChatListing, "agent" | "analysis"> | undefined,
): SingleAgent => chat?.agent ?? (chat?.analysis ? "analyst" : "software-engineer");
