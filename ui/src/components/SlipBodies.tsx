import type { ReactNode } from "react";
import type { ChangeData, SlipMessage } from "../../../src/core/wire.ts";
import { useOpenChangedFile } from "../blocks/openers.ts";
import { fileNotes } from "../change_view.ts";
import { checkText } from "../format.ts";
import { changeOf, criteriaOf, methodReviewOf, oneLine, planOf, toolOf } from "../slips.ts";
import Face from "./Face.tsx";
import Markdown from "./Markdown.tsx";

const PLAN_FACE_PX: number = 36;

type ChangedFile = ChangeData["files"][number];

function ChangedFileItem({ file }: { file: ChangedFile }): ReactNode {
  const open = useOpenChangedFile();
  return (
    <li>
      <button type="button" title="See what changed in it" onClick={(): void => open(file.file)}>
        {file.file}
        {fileNotes(file).map(
          (note): ReactNode => (
            <small key={note.word} className="ask-note" title={note.title}>
              {note.word}
            </small>
          ),
        )}
      </button>
      <span>
        +{file.added} −{file.removed}
      </span>
    </li>
  );
}

export function ChangeBody({ slip }: { slip: SlipMessage }): ReactNode {
  const change = changeOf(slip);
  if (!change) return null;
  return (
    <div className="ask-body">
      <ul className="ask-files">
        {change.files.map(
          (file): ReactNode => (
            <ChangedFileItem key={file.file} file={file} />
          ),
        )}
      </ul>
      {change.checks.length > 0 && (
        <div className="ask-checks">
          {change.checks.map(
            (check): ReactNode => (
              <span key={check.name} data-ok={String(check.ok)}>
                {checkText(check)}
              </span>
            ),
          )}
        </div>
      )}
    </div>
  );
}

export function PlanOrCriteria({ slip }: { slip: SlipMessage }): ReactNode {
  if (methodReviewOf(slip)) return <MethodReviewBody slip={slip} />;
  const tasks = planOf(slip);
  const criteria = criteriaOf(slip);
  if (!tasks.length && !criteria.length) return null;
  return (
    <ol className={tasks.length ? "ask-plan" : "ask-plan criteria"}>
      {tasks.map(
        (task): ReactNode => (
          <li key={task.id}>
            <Face name={task.role} size={PLAN_FACE_PX} />
            <span>{task.text}</span>
          </li>
        ),
      )}
      {criteria.map(
        (criterion): ReactNode => (
          <li key={criterion}>{criterion}</li>
        ),
      )}
    </ol>
  );
}

function MethodReviewBody({ slip }: { slip: SlipMessage }): ReactNode {
  const review = methodReviewOf(slip);
  if (!review) return null;
  return (
    <div className="ask-body method-review">
      <Markdown text={review.claim} />
      <ul>
        {review.objections.map(
          (objection): ReactNode => (
            <li key={objection.text} data-blocks={objection.blocks}>
              <b>{objection.blocks ? "Blocks the claim." : "Weakens it."}</b>
              <Markdown text={objection.text} />
            </li>
          ),
        )}
      </ul>
      <Markdown text={review.checked} />
    </div>
  );
}

export function ToolBody({ slip }: { slip: SlipMessage }): ReactNode {
  const call = toolOf(slip);
  if (!call) return null;
  if (call.definition) {
    const { name, means, script, value } = call.definition;
    return (
      <div className="ask-body definition">
        <p>
          <strong>{name}</strong>: {means}
        </p>
        <p>
          Computed by <code>{script}</code>. On today's data: {value}.
        </p>
      </div>
    );
  }
  const { line, more } = oneLine(call.detail);
  return (
    <div className="ask-body">
      <div className="ask-call">
        <span className="ask-detail">{call.tool}</span> {more ? null : line}
      </div>
      {more && <pre className="ask-text">{call.detail}</pre>}
    </div>
  );
}
