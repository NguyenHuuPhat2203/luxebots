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
  type EditedOutput,
  questionsOf,
  readEditedOutput,
  type SlipAnswering,
  type SlipOutcome,
  useHoldDockWhileAnswering,
  useQuestionPicks,
  useSlipAnswer,
} from "../useSlipAnswer.ts";
import { PlanEditor } from "./deferred_views.ts";
import { GateShots, gateScreenshots } from "./GateShots.tsx";
import Later from "./Later.tsx";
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

const INVALID_JSON = "Not valid JSON. Fix it or discard the edits.";
const PLAN_PROBLEMS = "The plan has problems. Fix them before you approve it.";

function problemOf(edited: EditedOutput, planProblems: number): string {
  if (edited.state === "invalid") return INVALID_JSON;
  return planProblems > 0 ? PLAN_PROBLEMS : "";
}

type OpenPlan = Record<string, unknown> | null;

function openPlanOf(slip: SlipMessage, isPending: boolean): OpenPlan {
  const isPlanGate = slip.kind === "gate" && slip.gate === "plan";
  return isPlanGate && isPending ? (slip.data ?? null) : null;
}

function detailsEdit(plan: OpenPlan, edit: string | null): string | null {
  return plan === null ? edit : null;
}

type SlipPlanProps = {
  slip: SlipMessage;
  plan: OpenPlan;
  isOpen: boolean;
  onEdit: (edit: string | null) => void;
  onProblems: (count: number) => void;
};

function SlipPlan({ slip, plan, isOpen, onEdit, onProblems }: SlipPlanProps): ReactNode {
  if (plan === null) return isOpen ? null : <PlanOrCriteria slip={slip} />;
  return (
    <Later isSilent>
      <PlanEditor
        data={plan}
        onEdit={(output: Record<string, unknown> | null): void =>
          onEdit(output === null ? null : JSON.stringify(output))
        }
        onProblems={onProblems}
      />
    </Later>
  );
}

type SlipProblemsProps = { problem: string; refusal: string };

function SlipProblems({ problem, refusal }: SlipProblemsProps): ReactNode {
  return (
    <>
      {problem && <div className="ask-error">{problem}</div>}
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
  if (slip.kind !== "gate" || slip.gate !== "spec" || !slip.data) return null;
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
  const [planProblems, setPlanProblems] = useState(0);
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
  const plan = openPlanOf(slip, isPending);
  const problem = problemOf(edited, planProblems);
  const choose = (index: number): void => {
    const choice = options[index];
    if (choice.now) void answering.send({ isApproved: false });
    else if (!choice.approve) {
      setRejectedWay(choice);
      answering.setRejecting(true);
    } else if (problem === "") {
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
      <SlipPlan
        slip={slip}
        plan={plan}
        isOpen={isOpen}
        onEdit={setEdit}
        onProblems={setPlanProblems}
      />
      {slip.kind === "change" && <ChangeBody slip={slip} />}
      {call && <ToolBody slip={slip} />}
      {isOpen && (
        <SlipDetails
          text={slip.text}
          edit={detailsEdit(plan, edit)}
          isInvalid={edited.state === "invalid"}
          onEdit={setEdit}
        />
      )}
      <SlipProblems problem={problem} refusal={refusal} />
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
