import type { ReactNode } from "react";
import type { SpecQuestion } from "../useSlipAnswer.ts";

const RadioToggle = "button" as const;

type QuestionProps = {
  question: SpecQuestion;
  picked: number;
  onPick: (option: number) => void;
};

function Question({ question, picked, onPick }: QuestionProps): ReactNode {
  return (
    <li>
      <span>{question.question}</span>
      <span className="ask-options" role="radiogroup" aria-label={question.question}>
        {question.options
          .map((text, place) => ({ text, place }))
          .map(
            ({ text, place }): ReactNode => (
              <RadioToggle
                type="button"
                key={place}
                role="radio"
                aria-checked={picked === place}
                className={place === question.recommended ? "recommended" : ""}
                title={place === question.recommended ? "Recommended" : undefined}
                onClick={(): void => onPick(place)}
              >
                {text}
              </RadioToggle>
            ),
          )}
      </span>
    </li>
  );
}

type SlipQuestionsProps = {
  questions: readonly SpecQuestion[];
  picked: readonly number[];
  onPick: (question: number, option: number) => void;
};

export default function SlipQuestions({
  questions,
  picked,
  onPick,
}: SlipQuestionsProps): ReactNode {
  return (
    <ol className="ask-questions">
      {questions
        .map((question, place) => ({ question, place }))
        .map(
          ({ question, place }): ReactNode => (
            <Question
              key={place}
              question={question}
              picked={picked[place]}
              onPick={(option: number): void => onPick(place, option)}
            />
          ),
        )}
    </ol>
  );
}
