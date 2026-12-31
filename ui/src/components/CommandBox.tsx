import {
  type ChangeEvent,
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { FeatureSummary } from "../../../src/core/wire.ts";
import { type CommandBoxName, ROLES } from "../types.ts";
import Icon from "./Icon.tsx";

type Choice = { label: string; hint?: string; run?: string; next?: ChoiceStep };
type ChoiceStep = {
  title: string;
  options?: Choice[];
  input?: { placeholder: string; run: (value: string) => string };
};

export type WaitingFeature = { id: string } & NonNullable<FeatureSummary["waiting"]>;

const waitingLabel = (waiting: WaitingFeature): string =>
  [waiting.id, waiting.gate, waiting.taskId].filter(Boolean).join(" · ");

function agentsStep(): ChoiceStep {
  return {
    title: "agents",
    options: [
      { label: "list", hint: "custom personas in .luxebots/agents/", run: "/agents" },
      {
        label: "copy a template",
        hint: "duplicate a built-in persona to edit",
        next: {
          title: "role",
          options: ROLES.map((role) => ({ label: role, run: `/agents copy ${role}` })),
        },
      },
    ],
  };
}

const decisionTitle = (waiting: readonly WaitingFeature[], title: string): string =>
  waiting.length ? title : "no feature is waiting for a decision";

function rejectChoice(waiting: WaitingFeature): Choice {
  const run = (value: string): string => `/reject ${waiting.id} ${value}`;
  return {
    label: waitingLabel(waiting),
    next: { title: "what to change", input: { placeholder: "what to change", run } },
  };
}

function firstStepOf(
  box: CommandBoxName,
  features: string[],
  waiting: WaitingFeature[],
): ChoiceStep {
  switch (box) {
    case "/agents":
      return agentsStep();
    case "/approve":
      return {
        title: decisionTitle(waiting, "feature to approve"),
        options: waiting.map((entry) => ({
          label: waitingLabel(entry),
          run: `/approve ${entry.id}`,
        })),
      };
    case "/reject":
      return {
        title: decisionTitle(waiting, "feature to send back"),
        options: waiting.map(rejectChoice),
      };
    case "/delete":
      return {
        title: "feature to wipe and restart",
        options: features.map((feature) => ({ label: feature, run: `/delete ${feature}` })),
      };
  }
}

type CommandBoxProps = {
  box: CommandBoxName;
  features: string[];
  waiting: WaitingFeature[];
  run: (text: string) => void;
  close: () => void;
};

type Picker = {
  levels: string[];
  isNested: boolean;
  step: ChoiceStep;
  choices: Choice[];
  activeIndex: number;
  setActiveIndex: (index: number) => void;
  value: string;
  setValue: (value: string) => void;
  back: () => void;
  choose: (choice: Choice) => void;
  submit: () => void;
};

function usePicker({ box, features, waiting, run, close }: CommandBoxProps): Picker {
  const [stack, setStack] = useState<{ label: string; step: ChoiceStep }[]>(() => [
    { label: box, step: firstStepOf(box, features, waiting) },
  ]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [value, setValue] = useState("");
  const { step } = stack[stack.length - 1];
  const back = (): void => {
    setActiveIndex(0);
    setValue("");
    if (stack.length > 1) setStack(stack.slice(0, -1));
    else close();
  };
  const choose = (choice: Choice): void => {
    if (choice.run) run(choice.run);
    if (!choice.next) {
      close();
      return;
    }
    setStack([...stack, { label: choice.label, step: choice.next }]);
    setActiveIndex(0);
  };
  const submit = (): void => {
    const typed = value.trim();
    if (!typed || !step.input) return;
    run(step.input.run(typed));
    close();
  };
  return {
    levels: stack.map((level) => level.label),
    isNested: stack.length > 1,
    step,
    choices: step.options ?? [],
    activeIndex,
    setActiveIndex,
    value,
    setValue,
    back,
    choose,
    submit,
  };
}

function onBoxKey(event: KeyboardEvent, picker: Picker): void {
  const { step, choices, activeIndex, setActiveIndex, back, choose } = picker;
  if (event.key === "Escape") {
    event.preventDefault();
    back();
    return;
  }
  if (step.input || !choices.length) return;
  const move = { ArrowDown: 1, ArrowUp: choices.length - 1 }[event.key];
  if (move !== undefined) {
    event.preventDefault();
    setActiveIndex((activeIndex + move) % choices.length);
  }
  if (event.key === "Enter") {
    event.preventDefault();
    choose(choices[activeIndex]);
  }
}

export default function CommandBox(props: CommandBoxProps): ReactNode {
  const picker = usePicker(props);
  const { step, isNested, levels } = picker;
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!step.input) (list.current ?? root.current)?.focus();
  }, [step]);
  return (
    <div
      className="command-box"
      role="dialog"
      aria-label={props.box}
      tabIndex={-1}
      ref={root}
      onKeyDown={(event: KeyboardEvent): void => onBoxKey(event, picker)}
    >
      <div className="head">
        <b>
          {levels.map((level, depth) => (
            <Fragment key={levels.slice(0, depth + 1).join("/")}>
              {depth > 0 && (
                <>
                  {" "}
                  <Icon name="chevron-right" />{" "}
                </>
              )}
              {level}
            </Fragment>
          ))}
        </b>
        <span>{step.title}</span>
      </div>
      <StepBody picker={picker} list={list} />
      <div className="keys">
        {step.input ? "Enter send" : "Up or Down move · Enter choose"} · Esc{" "}
        {isNested ? "back" : "close"}
      </div>
    </div>
  );
}

type StepBodyProps = { picker: Picker; list: RefObject<HTMLUListElement | null> };

function focusWhenShown(element: HTMLInputElement | null): void {
  element?.focus();
}

function StepBody({ picker, list }: StepBodyProps): ReactNode {
  const { step, choices, value, setValue, submit } = picker;
  if (step.input)
    return (
      <input
        ref={focusWhenShown}
        type="text"
        autoComplete="off"
        placeholder={step.input.placeholder}
        value={value}
        onChange={(event: ChangeEvent<HTMLInputElement>): void => setValue(event.target.value)}
        onKeyDown={(event: KeyboardEvent): void => {
          if (event.key === "Enter") submit();
        }}
        aria-label={step.title}
      />
    );
  if (!choices.length) return <p>Nothing to choose.</p>;
  return <ChoiceList picker={picker} list={list} />;
}

function ChoiceList({ picker, list }: StepBodyProps): ReactNode {
  const id = useId();
  const { step, choices, activeIndex, setActiveIndex, choose } = picker;
  return (
    <ul
      className="picks"
      role="listbox"
      tabIndex={0}
      ref={list}
      aria-label={step.title}
      aria-activedescendant={`${id}-${activeIndex}`}
    >
      {choices.map((choice, i) => (
        <li
          key={choice.label}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === activeIndex}
          className={i === activeIndex ? "active" : ""}
          onMouseEnter={(): void => setActiveIndex(i)}
          onMouseDown={(event: MouseEvent): void => {
            event.preventDefault();
            choose(choice);
          }}
        >
          <b>{choice.label}</b>
          {choice.hint && <span>{choice.hint}</span>}
          {choice.next && (
            <i className="more">
              <Icon name="chevron-right" />
            </i>
          )}
        </li>
      ))}
    </ul>
  );
}
