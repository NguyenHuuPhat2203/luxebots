import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeData, SlipMessage } from "../../../src/core/wire.ts";
import {
  type Answer,
  type Choice,
  changeOf,
  checksNote,
  choices,
  reasonHint,
  reasonRequired,
  slipId,
  slipTitle,
  takesFocus,
  toolOf,
} from "../slips.ts";
import {
  questionsOf,
  readEditedOutput,
  type SlipAnswering,
  type SlipOutcome,
  useHoldDockWhileAnswering,
  useQuestionPicks,
  useSlipAnswer,
} from "../useSlipAnswer.ts";
import { GateShots, gateScreenshots } from "./GateShots.tsx";
import { ChangeBody, PlanOrCriteria, ToolBody } from "./SlipBodies.tsx";
import { ChoiceList, RejectBox } from "./SlipDecision.tsx";
import SlipDetails from "./SlipDetails.tsx";
import SlipQuestions from "./SlipQuestions.tsx";

function changeNote(change: ChangeData): string {
  const held = change.held.length > 0 ? [`Held for you: ${change.held.join("; ")}.`] : [];
  return [checksNote(change), ...held].join(" ");
}

function stampText(outcome: SlipOutcome, isTool: boolean): string {
  if (outcome === "approved") return "Approved";
  return isTool ? "Denied" : "Rejected";
}

type SlipTitleProps = {
  slip: SlipMessage;
  featureId: string | undefined;
  outcome: SlipOutcome;
  isOpen: boolean;
  onToggle: () => void;
};

function SlipHeading({ slip, featureId, outcome, isOpen, onToggle }: SlipTitleProps): ReactNode {
  const isTool = toolOf(slip) !== null;
  return (
    <div className="ask-title">
      <h2>{slipTitle(slip)}</h2>
      {featureId && <small>{featureId}</small>}
      {outcome !== "pending" ? (
        <span className="ask-stamp">{stampText(outcome, isTool)}</span>
      ) : (
        !isTool && (
          <button type="button" className="edit" onClick={onToggle}>
            {isOpen ? "Less" : "Details"}
          </button>
        )
      )}
    </div>
  );
}

type SlipProblemsProps = { isInvalid: boolean; refusal: string };

function SlipProblems({ isInvalid, refusal }: SlipProblemsProps): ReactNode {
  return (
    <>
      {isInvalid && <div className="ask-error">Not valid JSON. Fix it or discard the edits.</div>}
      {refusal && (
        <div className="ask-error" role="alert">
          {refusal}
        </div>
      )}
    </>
  );
}

type EditToggleProps = {
  slip: SlipMessage;
  edit: string | null;
  onEdit: (edit: string | null) => void;
};

function EditToggle({ slip, edit, onEdit }: EditToggleProps): ReactNode {
  const isEditable = slip.gate === "spec" || slip.gate === "plan";
  if (slip.kind !== "gate" || !isEditable || !slip.data) return null;
  return (
    <div className="ask-row">
      <button
        type="button"
        className="edit"
        onClick={(): void => onEdit(edit === null ? JSON.stringify(slip.data, null, 2) : null)}
      >
        {edit === null ? "Edit" : "Discard edits"}
      </button>
    </div>
  );
}

type SlipVerdictProps = {
  slip: SlipMessage;
  answering: SlipAnswering;
  rejectedWay: Choice | undefined;
  onBack: () => void;
  children: ReactNode;
};

function SlipVerdict(properties: SlipVerdictProps): ReactNode {
  const { slip, answering, rejectedWay, onBack, children } = properties;
  const { isRejecting, reason, setReason, send } = answering;
  if (!isRejecting) return children;
  return (
    <RejectBox
      reason={reason}
      placeholder={rejectedWay?.hint ?? reasonHint(slip)}
      label={toolOf(slip) ? "Why deny it" : "What should change"}
      canSend={!!reason.trim() || !reasonRequired(slip)}
      onReason={setReason}
      onSend={(): void => void send({ isApproved: false, way: rejectedWay })}
      onBack={onBack}
    />
  );
}

type SlipCardProps = {
  slip: SlipMessage;
  composerHasText: boolean;
  featureId?: string;
  onAnswering: (slipKey: string, isAnswering: boolean) => void;
  onAnswer: (answer: Answer) => Promise<string | null>;
};

export default function SlipCard({
  slip,
  composerHasText,
  featureId,
  onAnswering,
  onAnswer,
}: SlipCardProps): ReactNode {
  const answering = useSlipAnswer(onAnswer);
  const { outcome, isSending, refusal, isRejecting } = answering;
  const questions = slip.gate === "spec" ? questionsOf(slip.data) : [];
  const picks = useQuestionPicks(slip.data, questions);
  const [isOpen, setOpen] = useState(false);
  const [edit, setEdit] = useState<string | null>(null);
  const [focused, setFocused] = useState(0);
  const [rejectedWay, setRejectedWay] = useState<Choice>();
  const listRef = useRef<HTMLUListElement>(null);
  const [takesFocusOnOpen] = useState(() => takesFocus(slip.kind, composerHasText));
  useEffect(() => {
    if (takesFocusOnOpen) listRef.current?.focus();
  }, [takesFocusOnOpen]);
  useHoldDockWhileAnswering(slipId(slip), isRejecting || isSending, onAnswering);
  const edited = useMemo(() => readEditedOutput(edit), [edit]);
  const call = toolOf(slip);
  const change = changeOf(slip);
  const shots = gateScreenshots(slip.gate, slip.data);
  const isOnce = (call as { once?: boolean } | null)?.once === true;
  const options = choices(slip, edit !== null).filter(
    (choice) => !(isOnce && choice.scope === "chat"),
  );
  const isPending = outcome === "pending";
  const choose = (index: number): void => {
    const choice = options[index];
    if (choice.now) void answering.send({ isApproved: false });
    else if (!choice.approve) {
      setRejectedWay(choice);
      answering.setRejecting(true);
    } else if (edited.state !== "invalid") {
      const output =
        edited.state === "valid" ? edited.output : (choice.output ?? picks.answeredData);
      void answering.send({ isApproved: true, way: choice, output });
    }
  };
  const backToChoices = (): void => {
    answering.setRejecting(false);
    setTimeout(() => listRef.current?.focus());
  };
  return (
    <div className={`ask${isPending ? "" : " off"}`} aria-busy={isSending}>
      <SlipHeading
        slip={slip}
        featureId={featureId}
        outcome={outcome}
        isOpen={isOpen}
        onToggle={(): void => setOpen(!isOpen)}
      />
      {!isOpen && <PlanOrCriteria slip={slip} />}
      {slip.kind === "change" && <ChangeBody slip={slip} />}
      {call && <ToolBody slip={slip} />}
      {isOpen && (
        <SlipDetails
          text={slip.text}
          edit={edit}
          isInvalid={edited.state === "invalid"}
          onEdit={setEdit}
        />
      )}
      <SlipProblems isInvalid={edited.state === "invalid"} refusal={refusal} />
      {isOpen && shots && <GateShots screenshots={shots} />}
      {isOpen && isPending && <EditToggle slip={slip} edit={edit} onEdit={setEdit} />}
      {isPending && questions.length > 0 && (
        <SlipQuestions questions={questions} picked={picks.picked} onPick={picks.pick} />
      )}
      {(change || isPending) && (
        <div className="ask-foot">
          {change && !isRejecting && <p className="ask-detail">{changeNote(change)}</p>}
          {isPending && (
            <SlipVerdict
              slip={slip}
              answering={answering}
              rejectedWay={rejectedWay}
              onBack={backToChoices}
            >
              <ChoiceList
                options={options}
                focused={focused}
                onFocus={setFocused}
                onChoose={choose}
                listRef={listRef}
              />
            </SlipVerdict>
          )}
        </div>
      )}
    </div>
  );
}
