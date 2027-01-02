import { createContext, type ReactNode, useContext } from "react";
import type { ChannelMessage } from "../../../src/core/wire.ts";
import Icon from "./Icon.tsx";
import "../styles/challenge.css";

export type ChallengeChoice = "send" | "dismiss";

export type ChallengeActions = {
  answers: ReadonlySet<number>;
  settled: ReadonlySet<string>;
  challenge: (row: number) => void;
  settle: (card: string, choice: ChallengeChoice) => void;
};

export const ChallengeContext = createContext<ChallengeActions | null>(null);

export function ChallengeButton({ row }: { row: number | undefined }): ReactNode {
  const actions = useContext(ChallengeContext);
  if (row === undefined || !actions?.answers.has(row)) return null;
  return (
    <div className="challenge-ask">
      <button type="button" onClick={(): void => actions.challenge(row)}>
        <Icon name="triangle-alert" />
        Challenge this
      </button>
    </div>
  );
}

type Notice = Extract<ChannelMessage, { type: "notify" }>;

export function ChallengeCard({ notice }: { notice: Notice }): ReactNode {
  const actions = useContext(ChallengeContext);
  const { challenge, id } = notice;
  if (!challenge) return null;
  const { card } = challenge;
  const isOpen = actions !== null && !actions.settled.has(card);
  const [heading] = notice.text.split("\n");
  return (
    <section className="challenge-card" data-row={id} aria-label={heading}>
      <h3>{heading}</h3>
      {challenge.startedBy === "app" && <small>Started by the app: a report was written.</small>}
      {challenge.objections.length > 0 && (
        <ul>
          {challenge.objections.map(({ weight, lead, text }) => (
            <li key={`${weight} ${text}`}>
              <b data-weight={weight}>{lead}</b> {text}
            </li>
          ))}
        </ul>
      )}
      {challenge.checked && <p>{challenge.checked}</p>}
      {isOpen && (
        <div className="challenge-answer">
          {challenge.objections.length > 0 && (
            <button type="button" className="primary" onClick={() => actions.settle(card, "send")}>
              Send to the analyst
            </button>
          )}
          <button type="button" onClick={() => actions.settle(card, "dismiss")}>
            Dismiss
          </button>
        </div>
      )}
    </section>
  );
}
