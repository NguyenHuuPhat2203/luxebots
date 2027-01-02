import { type ReactNode, useMemo, useRef, useState } from "react";
import {
  canLink,
  type DraftTask,
  draftOf,
  type Link,
  linked,
  outputOf,
  type PlanProblem,
  problemsOf,
  sameTasks,
  turnPairs,
  unlinked,
  withChange,
  withNewTask,
  withoutTask,
} from "../plan_graph.ts";
import Icon from "./Icon.tsx";
import PlanGraph, { type GraphTask } from "./PlanGraph.tsx";
import PlanTaskForm from "./PlanTaskForm.tsx";

export type PlanEditorProps = {
  data: Record<string, unknown>;
  onEdit: (output: Record<string, unknown> | null) => void;
  onProblems: (count: number) => void;
};

export default function PlanEditor({ data, onEdit, onProblems }: PlanEditorProps): ReactNode {
  const original = useMemo(() => draftOf(data), [data]);
  const [draft, setDraft] = useState(original);
  const [selected, setSelected] = useState<string | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const problems = problemsOf(draft);
  const task = draft.find((entry: DraftTask) => entry.id === selected);

  const apply = (next: DraftTask[]): void => {
    setDraft(next);
    onProblems(problemsOf(next).length);
    onEdit(sameTasks(next, original) ? null : outputOf(data, next));
  };

  return (
    <div className="plan plan-editor">
      <div className="plan-editor-body">
        <div className="plan-editor-main">
          <PlanGraph
            tasks={draft.map(
              ({ id, role, instruction, dependsOn }: DraftTask): GraphTask => ({
                id,
                role,
                text: instruction,
                dependsOn,
              }),
            )}
            turns={turnPairs(draft)}
            selected={selected}
            onSelect={setSelected}
            linking={{
              canLink: (link: Link): boolean => canLink(draft, link),
              onLink: (link: Link): void => apply(linked(draft, link)),
              onUnlink: (link: Link): void => apply(unlinked(draft, link)),
            }}
          />
          <button
            type="button"
            ref={addRef}
            className="plan-action"
            onClick={(): void => {
              const next = withNewTask(draft);
              apply(next);
              setSelected(next.at(-1)?.id ?? null);
            }}
          >
            <Icon name="plus" />
            Add task
          </button>
          <ul className="plan-problems" aria-live="polite">
            {problems
              .filter(({ taskId }: PlanProblem) => taskId === null || taskId !== task?.id)
              .map(({ taskId, text }: PlanProblem) => (
                <li key={`${taskId} ${text}`}>{text}</li>
              ))}
          </ul>
        </div>
        {task && (
          <PlanTaskForm
            task={task}
            others={draft.filter((entry) => entry !== task).map((entry: DraftTask) => entry.id)}
            problems={problems.filter(({ taskId }: PlanProblem) => taskId === task.id)}
            editing={{
              canRunAfter: (id: string): boolean => canLink(draft, { from: id, to: task.id }),
              onChange: (change: Partial<DraftTask>): void => {
                apply(withChange(draft, task.id, change));
                if (change.id !== undefined) setSelected(change.id);
              },
              onRunAfter: (id: string, isOn: boolean): void => {
                const link = { from: id, to: task.id };
                apply(isOn ? linked(draft, link) : unlinked(draft, link));
              },
              onDelete: (): void => {
                apply(withoutTask(draft, task.id));
                setSelected(null);
                addRef.current?.focus();
              },
            }}
          />
        )}
      </div>
    </div>
  );
}
