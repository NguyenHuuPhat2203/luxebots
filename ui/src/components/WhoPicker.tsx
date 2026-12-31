import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  AGENT_CARDS,
  type AgentCard,
  SQUAD_CARDS,
  type SquadCard,
  singleName,
  type TaskPick,
} from "../agent_pick.ts";
import { roleName } from "../format.ts";
import { useDismiss } from "../shared.tsx";
import Avatar from "./Avatar.tsx";
import Icon from "./Icon.tsx";

const LIST_MARGIN_PX = 16;
const MIN_LIST_ROOM_PX = 180;
const BUTTON_FACE_PX = 20;
const OPTION_FACE_PX = 36;

type OpenList = {
  readonly kind: "single" | "squad";
  readonly opensUp: boolean;
  readonly room: number;
};

type WhoPickerProps = { task: TaskPick; onTask: (task: TaskPick) => void };

function placed(kind: OpenList["kind"], button: HTMLElement): OpenList {
  const { top, bottom } = button.getBoundingClientRect();
  const chatTop = button.closest(".chat")?.getBoundingClientRect().top ?? 0;
  const above = top - chatTop;
  const below = window.innerHeight - bottom;
  const opensUp = above > below;
  const room = Math.max(MIN_LIST_ROOM_PX, (opensUp ? above : below) - LIST_MARGIN_PX);
  return { kind, opensUp, room };
}

function squadName(task: TaskPick): string {
  return SQUAD_CARDS.find((card) => card.squad === task.squad)?.name ?? "";
}

export default function WhoPicker({ task, onTask }: WhoPickerProps): ReactNode {
  const [open, setOpen] = useState<OpenList | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const close = (): void => {
    if (root.current?.contains(document.activeElement)) trigger.current?.focus();
    setOpen(null);
  };
  useDismiss(open !== null, root, close);
  const toggle = (kind: OpenList["kind"], button: HTMLButtonElement): void => {
    trigger.current = button;
    setOpen(open?.kind === kind ? null : placed(kind, button));
  };
  const chooseSingle = (event: MouseEvent<HTMLButtonElement>): void => {
    if (!task.isSquad) {
      toggle("single", event.currentTarget);
      return;
    }
    setOpen(null);
    onTask({ ...task, isSquad: false });
  };
  const chooseSquad = (event: MouseEvent<HTMLButtonElement>): void => {
    if (!task.isSquad) onTask({ ...task, isSquad: true });
    toggle("squad", event.currentTarget);
  };
  const pick = (next: TaskPick): void => {
    onTask(next);
    close();
  };
  return (
    <div className="who" ref={root}>
      <button
        type="button"
        aria-pressed={!task.isSquad}
        aria-haspopup="listbox"
        aria-expanded={open?.kind === "single"}
        onClick={chooseSingle}
      >
        <span className="face">
          <Avatar name={task.agent} size={BUTTON_FACE_PX} />
        </span>
        <span>
          {task.isSquad || task.agent === "software-engineer" ? "Single" : singleName(task.agent)}
        </span>
        {!task.isSquad && <Icon name="chevron-down" />}
      </button>
      <button
        type="button"
        aria-pressed={task.isSquad}
        aria-haspopup="listbox"
        aria-expanded={open?.kind === "squad"}
        onClick={chooseSquad}
      >
        <Icon name="users-round" />
        <span>{task.isSquad ? `Squad · ${squadName(task)}` : "Squad"}</span>
        {task.isSquad && <Icon name="chevron-down" />}
      </button>
      {open && <Choices open={open} task={task} onPick={pick} onLeave={close} />}
    </div>
  );
}

type ChoicesProps = {
  open: OpenList;
  task: TaskPick;
  onPick: (task: TaskPick) => void;
  onLeave: () => void;
};

function moveFocus(event: KeyboardEvent<HTMLDivElement>): void {
  const options = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[role=option]"));
  const position = options.indexOf(document.activeElement as HTMLElement);
  const targets: Record<string, number> = {
    ArrowDown: position + 1,
    ArrowUp: position - 1,
    Home: 0,
    End: options.length - 1,
  };
  if (!Object.hasOwn(targets, event.key)) return;
  event.preventDefault();
  options[(targets[event.key] + options.length) % options.length]?.focus();
}

function Choices({ open, task, onPick, onLeave }: ChoicesProps): ReactNode {
  const list = useRef<HTMLDivElement>(null);
  useEffect((): void => {
    list.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
  }, []);
  return (
    <div
      ref={list}
      className={open.opensUp ? "who-list up" : "who-list"}
      style={{ maxHeight: open.room }}
      role="listbox"
      aria-label={open.kind === "single" ? "Agent" : "Kind of squad"}
      tabIndex={-1}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>): void => {
        if (event.key === "Tab") onLeave();
        else moveFocus(event);
      }}
    >
      {open.kind === "single"
        ? AGENT_CARDS.map((card) => (
            <AgentOption key={card.agent} card={card} task={task} onPick={onPick} />
          ))
        : SQUAD_CARDS.map((card) => (
            <SquadOption key={card.squad} card={card} task={task} onPick={onPick} />
          ))}
    </div>
  );
}

type OptionProps<Card> = { card: Card; task: TaskPick; onPick: (task: TaskPick) => void };

function AgentOption({ card, task, onPick }: OptionProps<AgentCard>): ReactNode {
  const isChosen = card.agent === task.agent;
  return (
    <button
      type="button"
      role="option"
      aria-selected={isChosen}
      tabIndex={isChosen ? 0 : -1}
      onClick={(): void => onPick({ ...task, isSquad: false, agent: card.agent })}
    >
      <span className="face">
        <Avatar name={card.agent} size={OPTION_FACE_PX} />
      </span>
      <span className="who-text">
        <b>{roleName(card.agent)}</b>
        <small>{card.about}</small>
      </span>
      <span className={card.changesFiles ? "who-tag changes" : "who-tag"}>
        {card.changesFiles ? "changes files" : "reads and advises"}
      </span>
      <span className="who-check">{isChosen && <Icon name="check" />}</span>
    </button>
  );
}

function SquadOption({ card, task, onPick }: OptionProps<SquadCard>): ReactNode {
  const isChosen = card.squad === task.squad;
  return (
    <button
      type="button"
      role="option"
      aria-selected={isChosen}
      tabIndex={isChosen ? 0 : -1}
      onClick={(): void => onPick({ ...task, isSquad: true, squad: card.squad })}
    >
      <Icon name={card.icon} />
      <span className="who-text">
        <b>{card.name}</b>
        <small>{card.about}</small>
      </span>
      <span className="who-check">{isChosen && <Icon name="check" />}</span>
    </button>
  );
}
