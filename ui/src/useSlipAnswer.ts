import { useEffect, useState } from "react";
import type { SpecData } from "../../src/core/wire.ts";
import type { Answer, Choice } from "./slips.ts";

export type SlipOutcome = "pending" | "approved" | "rejected";
export type SpecQuestion = NonNullable<SpecData["questions"]>[number];
export type SlipDecision = {
  isApproved: boolean;
  way?: Pick<Choice, "scope" | "to" | "output">;
  output?: object;
};
export type EditedOutput =
  | { state: "untouched" }
  | { state: "invalid" }
  | { state: "valid"; output: object };

function parseJson(text: string): object | null {
  try {
    return JSON.parse(text) as object | null;
  } catch {
    return null;
  }
}

export function readEditedOutput(edit: string | null): EditedOutput {
  if (edit === null) return { state: "untouched" };
  const output = parseJson(edit);
  return output === null ? { state: "invalid" } : { state: "valid", output };
}

function isSpecQuestion(value: unknown): value is SpecQuestion {
  return (
    typeof value === "object" &&
    value !== null &&
    "question" in value &&
    "options" in value &&
    Array.isArray(value.options)
  );
}

export function questionsOf(data: Record<string, unknown> | null | undefined): SpecQuestion[] {
  const questions = data?.questions;
  return Array.isArray(questions) ? questions.filter(isSpecQuestion) : [];
}

function initialPick({ answer, options, recommended }: SpecQuestion): number {
  return answer ? Math.max(options.indexOf(answer), 0) : recommended;
}

export type QuestionPicks = {
  picked: number[];
  pick: (question: number, option: number) => void;
  answeredData: object | undefined;
};

export function useQuestionPicks(
  data: Record<string, unknown> | null | undefined,
  questions: readonly SpecQuestion[],
): QuestionPicks {
  const [picked, setPicked] = useState(() => questions.map(initialPick));
  const isChanged = picked.some((option, i) => option !== questions[i].recommended);
  return {
    picked,
    pick: (question: number, option: number): void =>
      setPicked(picked.map((old, i) => (i === question ? option : old))),
    answeredData: isChanged
      ? {
          ...data,
          questions: questions.map((question, i) => ({
            ...question,
            answer: question.options[picked[i]],
          })),
        }
      : undefined,
  };
}

export type SlipAnswering = {
  outcome: SlipOutcome;
  isSending: boolean;
  refusal: string;
  isRejecting: boolean;
  setRejecting: (isRejecting: boolean) => void;
  reason: string;
  setReason: (reason: string) => void;
  send: (decision: SlipDecision) => Promise<void>;
};

export function useSlipAnswer(onAnswer: (answer: Answer) => Promise<string | null>): SlipAnswering {
  const [outcome, setOutcome] = useState<SlipOutcome>("pending");
  const [isSending, setSending] = useState(false);
  const [refusal, setRefusal] = useState("");
  const [isRejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const send = async ({ isApproved, way = {}, output }: SlipDecision): Promise<void> => {
    if (isSending) return;
    setRefusal("");
    setSending(true);
    const error = await onAnswer({
      approved: isApproved,
      reason: isApproved ? "" : reason.trim(),
      output: isApproved ? output : way.output,
      scope: way.scope,
      to: way.to,
    });
    setSending(false);
    if (error === null) setOutcome(isApproved ? "approved" : "rejected");
    else setRefusal(error);
  };
  return { outcome, isSending, refusal, isRejecting, setRejecting, reason, setReason, send };
}

export function useHoldDockWhileAnswering(
  slipKey: string,
  isAnswering: boolean,
  onAnswering: (slipKey: string, isAnswering: boolean) => void,
): void {
  useEffect(() => {
    if (!isAnswering) return;
    onAnswering(slipKey, true);
    return (): void => onAnswering(slipKey, false);
  }, [isAnswering, slipKey, onAnswering]);
}
