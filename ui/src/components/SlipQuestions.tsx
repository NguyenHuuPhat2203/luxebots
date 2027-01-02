import type { ReactNode } from "react";
import type { SpecQuestion } from "../useSlipAnswer.ts";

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
        {question.options.map(
          (text: string, index: number): ReactNode => (
            <button
              type="button"
              key={index}
              role="radio"
              aria-checked={picked === index}
              className={index === question.recommended ? "recommended" : ""}
              title={index === question.recommended ? "Recommended" : undefined}
              onClick={(): void => onPick(index)}
            >
              {text}
            </button>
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
      {questions.map(
        (question: SpecQuestion, index: number): ReactNode => (
          <Question
            key={index}
            question={question}
            picked={picked[index]}
            onPick={(option: number): void => onPick(index, option)}
          />
        ),
      )}
    </ol>
  );
}
