import type { SlipKind, SlipMessage, SpecData } from "../../core/wire.ts";
import { isRecord } from "../../std/values.ts";
import { gateOfSlip, labelOf, type Verb, verbs } from "../lines.ts";

export const ASK_TOOL = "vscode_askQuestions";

const PICKER_QUESTION_MAX_CHARS = 200;
const CHANGE_REJECT_QUESTION = "Reject the change: what should change?";

interface PickerOption {
  label: string;
  recommended?: boolean;
}

interface PickerQuestion {
  header: string;
  question: string;
  message?: string;
  options?: PickerOption[];
  allowFreeformInput?: boolean;
}

interface PickerArguments {
  questions: PickerQuestion[];
}

interface PickerAnswer {
  selected?: unknown;
  freeText?: unknown;
}

type PickerAnswers = Record<string, PickerAnswer | undefined>;

interface SlipWording {
  header: (ask: SlipMessage) => string;
  question: (ask: SlipMessage) => string;
  rejectQuestion: (ask: SlipMessage) => string;
}

function ofTask(ask: SlipMessage): string {
  return ask.taskId ? ` of task ${ask.taskId}` : "";
}

const PICKER_WORDING: Record<SlipKind, SlipWording> = {
  gate: {
    header: (ask: SlipMessage): string =>
      `${ask.channel} · ${gateOfSlip(ask)}${ask.taskId ? `:${ask.taskId}` : ""}`,
    question: (ask: SlipMessage): string =>
      `Approve the ${gateOfSlip(ask)}${ofTask(ask)} of feature ${ask.channel}?`,
    rejectQuestion: (ask: SlipMessage): string =>
      `Reject the ${gateOfSlip(ask)}${ofTask(ask)} of feature ${ask.channel}: what should change?`,
  },
  change: {
    header: (ask: SlipMessage): string => ask.key,
    question: (ask: SlipMessage): string => `Approve ${ask.text.split("\n")[0]}?`,
    rejectQuestion: (): string => CHANGE_REJECT_QUESTION,
  },
  tool: {
    header: (ask: SlipMessage): string => ask.key,
    question: (ask: SlipMessage): string => ask.text.split("\n").join(" "),
    rejectQuestion: (): string => CHANGE_REJECT_QUESTION,
  },
};

function fitted(question: string): string {
  if (question.length <= PICKER_QUESTION_MAX_CHARS) return question;
  const note = `… [the rest is hidden here: ${question.length} characters in all]`;
  return `${question.slice(0, PICKER_QUESTION_MAX_CHARS - note.length)}${note}`;
}

function wholeCall(ask: SlipMessage): string {
  const runs: number[] = (ask.text.match(/`+/g) ?? []).map((run: string): number => run.length);
  const fence: string = "`".repeat(Math.max(2, ...runs) + 1);
  return `${fence}\n${ask.text}\n${fence}`;
}

function isSpecData(data: unknown): data is SpecData {
  return isRecord(data) && (data.questions === undefined || Array.isArray(data.questions));
}

function specOf(ask: SlipMessage): SpecData {
  const data: unknown = ask.data;
  return isSpecData(data) ? data : ({} as SpecData);
}

function headerOf(ask: SlipMessage): string {
  return PICKER_WORDING[ask.kind].header(ask);
}

function rejectHeader(ask: SlipMessage): string {
  return `${headerOf(ask)} · what to change`;
}

function openQuestionHeader(ask: SlipMessage, index: number): string {
  return `${ask.channel} · Q${index + 1}`;
}

export function pickedVerb(ask: SlipMessage, choice: string | null): Verb | null {
  return verbs(ask).find((verb: Verb): boolean => labelOf(verb, ask) === choice) ?? null;
}

function openQuestions(ask: SlipMessage): PickerQuestion[] {
  const questions = ask.gate === "spec" ? (specOf(ask).questions ?? []) : [];
  return questions.map(
    (open, index: number): PickerQuestion => ({
      header: openQuestionHeader(ask, index),
      question: fitted(open.question),
      options: open.options.map(
        (label: string, position: number): PickerOption =>
          position === open.recommended ? { label, recommended: true } : { label },
      ),
      allowFreeformInput: true,
    }),
  );
}

export function slipQuestion(ask: SlipMessage): PickerArguments {
  const wording: SlipWording = PICKER_WORDING[ask.kind];
  if (ask.rejecting) {
    const question: string = fitted(wording.rejectQuestion(ask));
    return { questions: [{ header: rejectHeader(ask), question }] };
  }
  const asked: string = wording.question(ask);
  const decision: PickerQuestion = {
    header: headerOf(ask),
    question: fitted(asked),
    ...(ask.kind === "tool" &&
      asked.length > PICKER_QUESTION_MAX_CHARS && { message: wholeCall(ask) }),
    options: verbs(ask).map((verb: Verb): PickerOption => ({ label: labelOf(verb, ask) })),
    allowFreeformInput: false,
  };
  return { questions: [...openQuestions(ask), decision] };
}

export interface Picked {
  readonly choice: string | null;
  readonly why: string;
  readonly answers: PickerAnswers;
}

function parsedJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function isPickerAnswer(value: unknown): value is Required<PickerAnswer> {
  if (!isRecord(value) || !("selected" in value) || !("freeText" in value)) return false;
  return !value.freeText || typeof value.freeText === "string";
}

export function asPicked(answer: string, ask: SlipMessage): Picked | null {
  const reply: unknown = parsedJson(answer);
  const given: unknown = isRecord(reply) ? reply.answers : undefined;
  if (!isRecord(given)) return null;
  const answers = given as PickerAnswers;
  const own: unknown = answers[ask.rejecting ? rejectHeader(ask) : headerOf(ask)];
  if (!isPickerAnswer(own)) return null;
  const picks: unknown[] = Array.isArray(own.selected) ? own.selected : [];
  return {
    choice: picks.length === 1 && typeof picks[0] === "string" ? picks[0] : null,
    why: typeof own.freeText === "string" ? own.freeText.trim() : "",
    answers,
  };
}

function stringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function answerText(given: PickerAnswer): string {
  const selected: unknown = Array.isArray(given.selected) ? given.selected[0] : "";
  return stringOrEmpty(selected) || stringOrEmpty(given.freeText);
}

export function answered(ask: SlipMessage, picked: Picked): SpecData | null {
  const spec: SpecData = specOf(ask);
  let hasAnswer: boolean = false;
  const questions = (spec.questions ?? []).map((open, index: number) => {
    const answer: string = answerText(picked.answers[openQuestionHeader(ask, index)] ?? {});
    if (answer === "") return open;
    hasAnswer = true;
    return { ...open, answer };
  });
  return hasAnswer ? { ...spec, questions } : null;
}
