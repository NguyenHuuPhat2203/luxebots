import type {
  ChangeData,
  ChannelMessage,
  CopyTo,
  CopyView,
  FeatureSummary,
  MethodReviewData,
  SlipKind,
  SlipMessage,
  SlipsBody,
  SquadKind,
  ToolData,
} from "../../src/core/wire.ts";
import { request } from "./api.ts";

export const slipId = (slip: Pick<SlipMessage, "channel" | "key">): string =>
  `${slip.channel}|${slip.key}`;

export function applySlips(
  previous: readonly SlipMessage[],
  batch: readonly ChannelMessage[],
): SlipMessage[] {
  let slips = [...previous];
  for (const message of batch) {
    if (message.type === "ask") {
      const index = slips.findIndex((slip) => slipId(slip) === slipId(message));
      if (index < 0) slips.push(message);
      else slips[index] = message;
    } else if (message.type === "decision")
      slips = slips.filter((slip) => slipId(slip) !== slipId(message));
    else if (message.type === "reset")
      slips = slips.filter((slip) => slip.channel !== message.channel);
  }
  return slips;
}

export const touchesSlips = (batch: readonly ChannelMessage[]): boolean =>
  batch.some(
    (message) =>
      message.type === "ask" ||
      message.type === "decision" ||
      message.type === "reset" ||
      message.type === "state",
  );

export async function fetchSlips(fetchFn: typeof fetch = fetch): Promise<SlipMessage[] | null> {
  const reply = await request<SlipsBody>("/api/slips", undefined, fetchFn);
  return reply.ok && Array.isArray(reply.body.slips) ? reply.body.slips : null;
}

const ANSWER_ORDER: Record<SlipKind, number> = { tool: 0, change: 1, gate: 2 };

export const dockedSlips = (
  slips: readonly SlipMessage[],
  chat: string,
  features: readonly FeatureSummary[],
): SlipMessage[] =>
  slips
    .filter((slip) => (slipChat(slip, features) ?? chat) === chat)
    .sort((first, second) => ANSWER_ORDER[first.kind] - ANSWER_ORDER[second.kind]);

export function frontOf(
  list: readonly SlipMessage[],
  front: string,
  answering: string = "",
): SlipMessage | undefined {
  const answered = answering === "" ? undefined : list.find((slip) => slipId(slip) === answering);
  if (answered) return answered;
  const picked = list.find((slip) => slipId(slip) === front);
  if (picked?.kind === "tool") return picked;
  return list.find((slip) => slip.kind === "tool") ?? picked ?? list[0];
}

export const keepFront = (slips: readonly SlipMessage[], front: string): string =>
  slips.some((slip) => slipId(slip) === front) ? front : "";

const DEVELOPER_ROLE = "software-engineer";

type GateWords = {
  title: (data?: object | null) => string;
  brief: string;
  who: string;
  name?: string;
};

type SlipNaming = { kind: SlipKind; gate: string | null; data?: object | null };

const squadOf = (data?: object | null): SquadKind =>
  data && "squad" in data && data.squad === "research" ? "research" : "software";

export const methodReviewOf = (slip: Pick<SlipNaming, "data">): MethodReviewData | null =>
  squadOf(slip.data) === "research" && slip.data && "objections" in slip.data
    ? (slip.data as MethodReviewData)
    : null;

const fixed = (title: string) => (): string => title;

function methodReviewTitle(data?: object | null): string {
  const count = methodReviewOf({ data })?.objections.length ?? 0;
  return `Method review: ${count} objection${count === 1 ? "" : "s"}`;
}

const SOFTWARE_GATE: Record<string, GateWords> = {
  spec: {
    title: fixed("The requirements are ready for you"),
    brief: "Requirements are ready",
    who: "business-analyst",
  },
  plan: { title: fixed("The plan is ready for you"), brief: "Plan is ready", who: "tech-lead" },
  change: {
    title: fixed("A finished part is ready for you"),
    brief: "A part is ready",
    who: DEVELOPER_ROLE,
  },
  bugs: {
    title: fixed("QA found bugs: is this list right?"),
    brief: "Bugs were found",
    who: "quality-assurance",
  },
  done: { title: fixed("The work is ready for you"), brief: "Work is ready", who: "tech-lead" },
};

const GATE: Record<SquadKind, Record<string, GateWords>> = {
  software: SOFTWARE_GATE,
  research: {
    spec: {
      title: fixed("The question is ready for you"),
      brief: "Question is ready",
      who: "business-analyst",
      name: "question",
    },
    plan: { ...SOFTWARE_GATE.plan },
    change: {
      title: fixed("A finished experiment is ready for you"),
      brief: "An experiment is ready",
      who: DEVELOPER_ROLE,
      name: "experiment",
    },
    bugs: {
      title: methodReviewTitle,
      brief: "Method review has objections",
      who: "quality-assurance",
      name: "method review",
    },
    done: {
      title: fixed("The report is ready for you"),
      brief: "Report is ready",
      who: "tech-lead",
      name: "report",
    },
  },
};
const UNKNOWN_GATE: GateWords = {
  title: fixed("Your decision is needed"),
  brief: "Waits for you",
  who: "tech-lead",
};
const gateOf = ({ gate, data }: Pick<SlipNaming, "gate" | "data">): GateWords =>
  GATE[squadOf(data)][gate ?? ""] ?? UNKNOWN_GATE;

const approveOrChange = (_slip: SlipMessage, edited: boolean): Choice[] => [
  { label: edited ? "Approve edited" : "Approve", approve: true },
  { label: "Ask for changes", approve: false },
];

const METHOD_REVIEW_CHOICES: readonly Choice[] = [
  { label: "Send back to fix", approve: true },
  { label: "Accept as it is", approve: true, output: { answer: "accept" } },
  { label: "Reject the work", approve: false, output: { answer: "drop" }, hint: "Why end it?" },
];

const gateChoices = (slip: SlipMessage, edited: boolean): Choice[] =>
  methodReviewOf(slip) ? [...METHOD_REVIEW_CHOICES] : approveOrChange(slip, edited);

export const waysOf = (copy: CopyView): { label: string; to: CopyTo }[] => {
  const ways: { label: string; to: CopyTo }[] = [];
  if (copy.clash.length > 0) ways.push({ label: "Let the agent combine them", to: "mix" });
  ways.push({ label: "Bring into my folder", to: "folder" });
  if (copy.pr || copy.canRequestMerge)
    ways.push({ label: copy.pr ? `Push to ${copy.pr.ref}` : "Create pull request", to: "pr" });
  return ways;
};

const DEFINITION_CHOICES: readonly Choice[] = [
  { label: "Keep", approve: true },
  { label: "Change it", approve: false },
  { label: "No", approve: false, now: true },
];

const isDefinition = (slip: { kind: SlipKind; data?: unknown }): boolean =>
  slip.kind === "tool" && (slip.data as ToolData | null)?.definition !== undefined;

const toolChoices = (slip: SlipMessage): Choice[] => {
  if (isDefinition(slip)) return [...DEFINITION_CHOICES];
  const forThisChat: Choice = {
    label: `Approve ${toolOf(slip)?.tool ?? "this tool"} for this chat`,
    approve: true,
    scope: "chat",
  };
  return [
    { label: "Approve", approve: true },
    ...(toolOf(slip)?.once ? [] : [forThisChat]),
    { label: "Deny", approve: false },
  ];
};

const changeChoices = (slip: SlipMessage, edited: boolean): Choice[] => {
  const copy = changeOf(slip)?.copy;
  if (!copy) return approveOrChange(slip, edited);
  return [
    ...waysOf(copy).map((way) => ({ ...way, approve: true })),
    { label: "Ask for changes", approve: false },
  ];
};

type SlipFacts = {
  title: (slip: SlipNaming) => string;
  brief: (slip: SlipNaming) => string;
  says: (slip: SlipMessage, title?: string) => string;
  hint: string;
  reasonRequired: boolean;
  takesFocus: boolean;
  choices: (slip: SlipMessage, edited: boolean) => Choice[];
};

const SLIP: Record<SlipKind, SlipFacts> = {
  tool: {
    title: (slip: SlipNaming) =>
      isDefinition(slip) ? "Keep this definition?" : "Allow this step?",
    brief: (slip: SlipNaming) =>
      isDefinition(slip) ? "Asks to keep a definition" : "Asks to run a step",
    says: (slip: SlipMessage) =>
      isDefinition(slip)
        ? "A definition is waiting for your answer"
        : `A ${toolOf(slip)?.tool ?? "tool"} call is waiting for your approval`,
    hint: "Tell the agent why, or what to do instead (optional; Enter sends, Esc back)",
    reasonRequired: false,
    takesFocus: false,
    choices: toolChoices,
  },
  change: {
    title: () => "The change is ready for you",
    brief: () => "Change is ready",
    says: () => "Changes are waiting for you to keep or send back",
    hint: "What should change? (Enter sends, Esc back)",
    reasonRequired: true,
    takesFocus: true,
    choices: changeChoices,
  },
  gate: {
    title: (slip: SlipNaming) => gateOf(slip).title(slip.data),
    brief: (slip: SlipNaming) => gateOf(slip).brief,
    says: (slip: SlipMessage, title?: string) =>
      `${title || slip.channel}: the ${gateOf(slip).name ?? slip.gate} gate is waiting for you`,
    hint: "What should change? (Enter sends, Esc back)",
    reasonRequired: true,
    takesFocus: true,
    choices: gateChoices,
  },
};

export const slipTitle = (slip: SlipNaming): string => SLIP[slip.kind].title(slip);
export const slipBrief = (slip: SlipNaming): string => SLIP[slip.kind].brief(slip);
export const slipRole = (slip: SlipMessage, features: readonly FeatureSummary[]): string => {
  if (slip.kind !== "gate") return DEVELOPER_ROLE;
  const tasks = features.find((feature) => feature.id === slip.channel)?.tasks;
  return tasks?.find((task) => task.id === slip.taskId)?.role ?? gateOf(slip).who;
};

export const takesFocus = (kind: SlipKind, composerHasText: boolean): boolean =>
  !composerHasText && SLIP[kind].takesFocus;

export const slipChat = (slip: SlipMessage, features: readonly FeatureSummary[]): string | null =>
  slip.kind === "gate"
    ? (features.find((feature) => feature.id === slip.channel)?.chat ?? null)
    : slip.channel;

export const changeOf = (slip: SlipMessage): ChangeData | null =>
  slip.kind === "change" ? ((slip.data ?? null) as ChangeData | null) : null;
export const toolOf = (slip: SlipMessage): ToolData | null =>
  slip.kind === "tool" ? ((slip.data ?? null) as ToolData | null) : null;

const ONE_LINE_MAX_CHARACTERS = 120;

export function oneLine(
  detail: string,
  max: number = ONE_LINE_MAX_CHARACTERS,
): { line: string; more: boolean } {
  const lines = detail.split("\n").filter((line) => line.trim());
  const first = (lines[0] ?? "").trim();
  const isCut = first.length > max;
  return {
    line: isCut ? `${first.slice(0, max - 1)}…` : first,
    more: isCut || lines.length > 1,
  };
}

export const headFeature = (slip: SlipMessage, own: readonly string[]): string | undefined =>
  slip.kind === "gate" && !own.includes(slip.channel) ? slip.channel : undefined;

const PLAN_TEXT_MAX_CHARACTERS = 160;

type PlanTask = { id: string; role: string; text: string };
type RawTask = { id?: unknown; role: string; instruction: string };

const isRawTask = (value: unknown): value is RawTask => {
  if (typeof value !== "object" || value === null) return false;
  const task = value as Partial<Record<keyof RawTask, unknown>>;
  return typeof task.role === "string" && typeof task.instruction === "string";
};

const hasText = (value: unknown): value is { text: string } =>
  typeof value === "object" && value !== null && "text" in value && typeof value.text === "string";

const listIn = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export function planOf(slip: SlipMessage): PlanTask[] {
  const tasks = slip.gate === "plan" ? slip.data?.tasks : null;
  return listIn(tasks)
    .filter(isRawTask)
    .map((task) => ({
      id: String(task.id),
      role: task.role,
      text: oneLine(task.instruction, PLAN_TEXT_MAX_CHARACTERS).line,
    }));
}

export function criteriaOf(slip: SlipMessage): string[] {
  const criteria = slip.gate === "spec" ? slip.data?.acceptanceCriteria : null;
  return listIn(criteria)
    .filter(hasText)
    .map((criterion) => criterion.text);
}

export const checksNote = (data: ChangeData): string => {
  if (data.rounds === 0) return "No checks ran on it.";
  const round = `Checks, round ${data.rounds}:`;
  return data.checks.length === 0 ? `${round} none declared.` : round;
};

export type Choice = {
  label: string;
  approve: boolean;
  scope?: "chat";
  to?: CopyTo;
  now?: true;
  output?: object;
  hint?: string;
};

export const choices = (slip: SlipMessage, edited: boolean = false): Choice[] =>
  SLIP[slip.kind].choices(slip, edited);

export const reasonRequired = (slip: SlipMessage): boolean => SLIP[slip.kind].reasonRequired;

export const slipSays = (slip: SlipMessage, title?: string): string =>
  `${slipTitle(slip)} - ${SLIP[slip.kind].says(slip, title)}`;

export const reasonHint = (slip: SlipMessage): string => SLIP[slip.kind].hint;

export type Answer = {
  approved: boolean;
  reason: string;
  output?: object;
  scope?: "chat";
  to?: CopyTo;
};

export type AnswerBody = {
  channel: string;
  key: string;
  approved: boolean;
  reason: string | undefined;
  output: object | undefined;
  scope: "chat" | undefined;
  to: CopyTo | undefined;
};

export const answerBody = (slip: SlipMessage, answer: Answer): AnswerBody => ({
  channel: slip.channel,
  key: slip.key,
  approved: answer.approved,
  reason: answer.reason || undefined,
  output: answer.output,
  scope: answer.scope,
  to: answer.to,
});
