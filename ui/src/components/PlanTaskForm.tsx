import { type ChangeEvent, type KeyboardEvent, type ReactNode, useState } from "react";
import { roleName } from "../format.ts";
import { type DraftTask, PLAN_MODELS, PLAN_ROLES, type PlanProblem } from "../plan_graph.ts";
import Icon from "./Icon.tsx";

const FILE_ROWS = 3;
const INSTRUCTION_ROWS = 4;

type Editing = {
  canRunAfter: (id: string) => boolean;
  onChange: (change: Partial<DraftTask>) => void;
  onRunAfter: (id: string, isOn: boolean) => void;
  onDelete: () => void;
};

export type PlanTaskFormProps = {
  task: DraftTask;
  others: readonly string[];
  problems: readonly PlanProblem[];
  editing?: Editing;
};

type Typed = { of: string; text: string };

type TextFieldProps = { task: DraftTask; others: readonly string[]; editing: Editing };

function IdField({ task, others, editing }: TextFieldProps): ReactNode {
  const [typed, setTyped] = useState<Typed | null>(null);
  const text = typed?.of === task.id ? typed.text : task.id;
  const id = text.trim();
  const isTaken = id !== task.id && others.includes(id);
  const commit = (): void => {
    setTyped(null);
    if (id && id !== task.id && !isTaken) editing.onChange({ id });
  };
  return (
    <label>
      <span>Id</span>
      <input
        value={text}
        autoComplete="off"
        aria-invalid={isTaken || !id}
        onChange={(event: ChangeEvent<HTMLInputElement>): void =>
          setTyped({ of: task.id, text: event.target.value })
        }
        onBlur={commit}
        onKeyDown={(event: KeyboardEvent): void => {
          if (event.key === "Escape" && typed) {
            event.stopPropagation();
            setTyped(null);
          }
          if (event.key !== "Enter") return;
          event.preventDefault();
          commit();
        }}
      />
      {isTaken && <small role="alert">Another task is called {id}.</small>}
    </label>
  );
}

const RUNS_ALONE = "With no file named, it never runs at the same time as another task.";

function FilesField({ task, editing }: Omit<TextFieldProps, "others">): ReactNode {
  const [typed, setTyped] = useState<Typed | null>(null);
  return (
    <label>
      <span>Files it changes, one per line</span>
      <textarea
        className="plan-files"
        rows={FILE_ROWS}
        value={typed?.of === task.id ? typed.text : task.files.join("\n")}
        spellCheck={false}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>): void => {
          const text = event.target.value;
          setTyped({ of: task.id, text });
          const files = text
            .split("\n")
            .map((line: string) => line.trim())
            .filter(Boolean);
          editing.onChange({ files });
        }}
        onBlur={(): void => setTyped(null)}
      />
      {task.files.length === 0 && <small>{RUNS_ALONE}</small>}
    </label>
  );
}

type ChoiceFieldProps = {
  label: string;
  value: string;
  choices: readonly string[];
  nameOf: (choice: string) => string;
  onPick: (choice: string) => void;
};

function ChoiceField({ label, value, choices, nameOf, onPick }: ChoiceFieldProps): ReactNode {
  const offered = choices.includes(value) ? choices : [value, ...choices];
  return (
    <label>
      <span>{label}</span>
      <select
        value={value}
        onChange={(event: ChangeEvent<HTMLSelectElement>): void => onPick(event.target.value)}
      >
        {offered.map((choice: string) => (
          <option key={choice} value={choice}>
            {nameOf(choice)}
          </option>
        ))}
      </select>
    </label>
  );
}

function RunsAfter({ task, others, editing }: TextFieldProps): ReactNode {
  const offered = [...new Set([...others, ...task.dependsOn])];
  if (!offered.length) return null;
  return (
    <fieldset>
      <legend>Runs after</legend>
      {offered.map((id: string) => {
        const isOn = task.dependsOn.includes(id);
        return (
          <label key={id} className="plan-check">
            <input
              type="checkbox"
              checked={isOn}
              disabled={!isOn && !editing.canRunAfter(id)}
              onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                editing.onRunAfter(id, event.target.checked)
              }
            />
            {id}
          </label>
        );
      })}
    </fieldset>
  );
}

function TaskFacts({ task }: { task: DraftTask }): ReactNode {
  return (
    <dl>
      <dt>Id</dt>
      <dd>{task.id}</dd>
      <dt>Agent</dt>
      <dd>{roleName(task.role)}</dd>
      <dt>Model</dt>
      <dd>{task.model}</dd>
      <dt>Runs after</dt>
      <dd>{task.dependsOn.join(", ") || "Nothing"}</dd>
      <dt>Files it changes</dt>
      <dd className="plan-files">{task.files.join("\n") || `None named. ${RUNS_ALONE}`}</dd>
      <dt>What to do</dt>
      <dd>{task.instruction}</dd>
    </dl>
  );
}

export default function PlanTaskForm(properties: PlanTaskFormProps): ReactNode {
  const { task, others, problems, editing } = properties;
  return (
    <section className="plan plan-form" aria-label={`Task ${task.id}`}>
      {editing ? (
        <>
          <IdField task={task} others={others} editing={editing} />
          <ChoiceField
            label="Agent"
            value={task.role}
            choices={PLAN_ROLES}
            nameOf={roleName}
            onPick={(role: string): void => editing.onChange({ role })}
          />
          <ChoiceField
            label="Model"
            value={task.model}
            choices={PLAN_MODELS}
            nameOf={(model: string): string => model}
            onPick={(model: string): void => editing.onChange({ model })}
          />
          <RunsAfter task={task} others={others} editing={editing} />
          <FilesField task={task} editing={editing} />
          <label>
            <span>What to do</span>
            <textarea
              rows={INSTRUCTION_ROWS}
              value={task.instruction}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>): void =>
                editing.onChange({ instruction: event.target.value })
              }
            />
          </label>
        </>
      ) : (
        <TaskFacts task={task} />
      )}
      {problems.length > 0 && (
        <ul className="plan-problems">
          {problems.map(({ text }: PlanProblem) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
      {editing && (
        <button type="button" className="plan-action" onClick={editing.onDelete}>
          <Icon name="trash-2" />
          Delete task
        </button>
      )}
    </section>
  );
}
