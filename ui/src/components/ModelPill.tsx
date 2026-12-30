import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
} from "react";
import type { ModelChoice, ModelsBody } from "../../../src/core/wire.ts";
import {
  AUTO,
  DEFAULTS,
  effortsOf,
  modelNamed,
  nameOfModel,
  settled,
  withEffort,
  withModel,
} from "../model_pick.ts";
import { timeAgo, useDismiss } from "../shared.tsx";
import type { ModelPick } from "../types.ts";
import { useModels } from "../useModels.ts";
import Icon from "./Icon.tsx";

type RadioOption = { id: string; label: string; tag?: string; about?: string };

type RadioGroupProps = {
  title: string;
  options: RadioOption[];
  value: string;
  onSet: (id: string) => void;
  children?: ReactNode;
};

const radioState = (isChecked: boolean): ButtonHTMLAttributes<HTMLButtonElement> => ({
  role: "radio",
  "aria-checked": isChecked,
  tabIndex: isChecked ? 0 : -1,
});

function moveChoice(event: ReactKeyboardEvent<HTMLDivElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const radios = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[role=radio]"));
  const current = radios.findIndex(
    (radio: HTMLElement): boolean => radio === document.activeElement,
  );
  const step = event.key === "ArrowDown" ? 1 : -1;
  const next = radios[(current + step + radios.length) % radios.length];
  next?.click();
  next?.focus();
}

function RadioGroup({ title, options, value, onSet, children }: RadioGroupProps): ReactNode {
  return (
    <div role="radiogroup" aria-label={title} onKeyDown={moveChoice}>
      <span className="pill-title">{title}</span>
      {options.map(
        (option: RadioOption): ReactNode => (
          <button
            key={option.id}
            type="button"
            {...radioState(option.id === value)}
            onClick={(): void => onSet(option.id)}
          >
            <span>
              {option.label}
              {option.tag && <small className="pill-tag">{option.tag}</small>}
              {option.about && <small>{option.about}</small>}
            </span>
            {option.id === value && <Icon name="check" />}
          </button>
        ),
      )}
      {children}
    </div>
  );
}

const POPOVER_CHROME_PX = 74;
const MIN_LIST_ROOM_PX = 150;
const MAX_LIST_ROOM_PX = 460;

const modelOption = (model: ModelChoice): RadioOption => ({
  id: model.id,
  label: model.name,
  about: model.about,
  tag: model.alias === DEFAULTS.model ? "Default" : undefined,
});

function askedAgo(askedAt: number): string {
  const ago = timeAgo(askedAt);
  return ago === "now" ? "just now" : `${ago} ago`;
}

type Popover = {
  isOpen: boolean;
  listRoom: number;
  box: RefObject<HTMLDivElement | null>;
  button: RefObject<HTMLButtonElement | null>;
  toggle: (event: ReactMouseEvent<HTMLButtonElement>) => void;
};

function usePillPopover(load: () => Promise<void>): Popover {
  const [isOpen, setIsOpen] = useState(false);
  const [listRoom, setListRoom] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = (): void => {
    if (box.current?.contains(document.activeElement)) button.current?.focus();
    setIsOpen(false);
  };
  useDismiss(isOpen, box, close);
  useEffect((): void => {
    if (!isOpen) return;
    void load();
    box.current?.querySelector<HTMLElement>("[role=radio][aria-checked=true]")?.focus();
  }, [isOpen, load]);
  const toggle = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    const chatTop = event.currentTarget.closest(".chat")?.getBoundingClientRect().top ?? 0;
    setListRoom(event.currentTarget.getBoundingClientRect().top - chatTop - POPOVER_CHROME_PX);
    setIsOpen(!isOpen);
  };
  return { isOpen, listRoom, box, button, toggle };
}

type ModelPillProps = { pick: ModelPick; onPick: (pick: ModelPick) => void };

export default function ModelPill({ pick, onPick }: ModelPillProps): ReactNode {
  const { body, models, load } = useModels();
  const { isOpen, listRoom, box, button, toggle } = usePillPopover(load);
  const [isShowingOlder, setIsShowingOlder] = useState(false);
  const effective = settled(pick);
  const name = nameOfModel(models, effective.model);
  const efforts = effortsOf(models, pick);
  const room = Math.max(MIN_LIST_ROOM_PX, Math.min(MAX_LIST_ROOM_PX, listRoom));
  return (
    <div className="model-pill" ref={box}>
      <button
        type="button"
        className="ghost pill"
        ref={button}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label={`Model and effort: ${name}, ${effective.effort}`}
        onClick={toggle}
      >
        {name}
        {efforts.length > 0 && <span>· {effective.effort}</span>}
        <Icon name="chevron-down" />
      </button>
      {isOpen && (
        <div
          className="pill-popover"
          role="dialog"
          aria-label="Model and effort"
          style={{ "--room": `${room}px` } as CSSProperties}
        >
          <PillGroups
            models={models}
            pick={pick}
            onPick={onPick}
            isShowingOlder={isShowingOlder}
            onShowOlder={(): void => setIsShowingOlder(true)}
          />
          {body && <ModelsSource body={body} load={load} />}
        </div>
      )}
    </div>
  );
}

type PillGroupsProps = ModelPillProps & {
  models: ModelChoice[];
  isShowingOlder: boolean;
  onShowOlder: () => void;
};

function PillGroups(props: PillGroupsProps): ReactNode {
  const { models, pick, onPick } = props;
  const effective = settled(pick);
  const efforts = effortsOf(models, pick);
  return (
    <div className="pill-groups">
      <ModelGroup {...props} />
      {efforts.length > 0 && (
        <RadioGroup
          title="Effort"
          options={efforts.map((id: string): RadioOption => ({ id, label: id }))}
          value={effective.effort}
          onSet={(effort: string): void => onPick(withEffort(pick, effort))}
        />
      )}
    </div>
  );
}

function ModelGroup(props: PillGroupsProps): ReactNode {
  const { models, pick, onPick, isShowingOlder, onShowOlder } = props;
  const effective = settled(pick);
  const picked = modelNamed(models, effective.model);
  const older = models.filter((model: ModelChoice): boolean => model.alias === "");
  const isEveryModelShown = isShowingOlder || picked?.alias === "";
  const listed = isEveryModelShown
    ? models
    : models.filter((model: ModelChoice): boolean => model.alias !== "");
  return (
    <RadioGroup
      title="Model"
      options={[
        { id: AUTO, label: "Auto", about: "luxebots picks for each message" },
        ...listed.map(modelOption),
      ]}
      value={picked?.id ?? effective.model}
      onSet={(id: string): void => onPick(withModel(models, pick, id))}
    >
      {older.length > 0 && !isEveryModelShown && (
        <button type="button" className="pill-more" onClick={onShowOlder}>
          Older versions
          <Icon name="chevron-down" />
        </button>
      )}
    </RadioGroup>
  );
}

type ModelsSourceProps = { body: ModelsBody; load: (again?: boolean) => Promise<void> };

function ModelsSource({ body, load }: ModelsSourceProps): ReactNode {
  const [isAsking, setIsAsking] = useState(false);
  const askAgain = (): void => {
    setIsAsking(true);
    void load(true).finally((): void => setIsAsking(false));
  };
  return (
    <div className="pill-from">
      <span role={body.why ? "alert" : undefined}>
        {body.why || `From Claude Code ${body.version ?? ""}, asked ${askedAgo(body.at)}`}
      </span>
      <button
        type="button"
        className="icon-button"
        title="Ask again"
        aria-label="Ask Claude Code again"
        disabled={isAsking}
        onClick={askAgain}
      >
        <Icon name="refresh-cw" />
      </button>
    </div>
  );
}
