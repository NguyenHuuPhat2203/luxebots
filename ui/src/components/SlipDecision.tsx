import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useId,
  type MouseEvent,
  type ChangeEvent,
} from "react";
import type { Choice } from "../slips.ts";

const Listbox = "ul" as const;
const ListboxOption = "li" as const;
const CHOICE_STEPS: ReadonlyMap<string, number> = new Map([
  ["ArrowDown", 1],
  ["ArrowRight", 1],
  ["ArrowUp", -1],
  ["ArrowLeft", -1],
]);

type ChoiceListProps = {
  options: readonly Choice[];
  focused: number;
  onFocus: (index: number) => void;
  onChoose: (index: number) => void;
  listRef: Ref<HTMLUListElement>;
};

export function ChoiceList({
  options,
  focused,
  onFocus,
  onChoose,
  listRef,
}: ChoiceListProps): ReactNode {
  const id = useId();
  const onKeyDown = (event: KeyboardEvent): void => {
    const step = CHOICE_STEPS.get(event.key);
    if (step !== undefined) {
      event.preventDefault();
      onFocus((focused + step + options.length) % options.length);
    }
    if (event.key === "Enter") {
      event.preventDefault();
      onChoose(focused);
    }
  };
  return (
    <Listbox
      className="picks"
      role="listbox"
      tabIndex={0}
      ref={listRef}
      aria-label="Decision"
      aria-orientation="horizontal"
      aria-activedescendant={`${id}-${focused}`}
      onKeyDown={onKeyDown}
    >
      {options.map(
        (option, i): ReactNode => (
          <ListboxOption
            key={option.label}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === focused}
            className={i === focused ? "active" : undefined}
            data-main={i === 0 ? "" : undefined}
            onMouseEnter={(): void => onFocus(i)}
            onMouseDown={(event: MouseEvent): void => {
              event.preventDefault();
              onChoose(i);
            }}
          >
            {option.label}
          </ListboxOption>
        ),
      )}
    </Listbox>
  );
}

function focusOnMount(element: HTMLInputElement | null): void {
  element?.focus();
}

type RejectBoxProps = {
  reason: string;
  placeholder: string;
  label: string;
  canSend: boolean;
  onReason: (reason: string) => void;
  onSend: () => void;
  onBack: () => void;
};

export function RejectBox({
  reason,
  placeholder,
  label,
  canSend,
  onReason,
  onSend,
  onBack,
}: RejectBoxProps): ReactNode {
  return (
    <input
      ref={focusOnMount}
      className="ask-reject"
      placeholder={placeholder}
      aria-label={label}
      value={reason}
      onChange={(event: ChangeEvent<HTMLInputElement>): void => onReason(event.target.value)}
      onKeyDown={(event: KeyboardEvent): void => {
        if (event.key === "Enter" && canSend) onSend();
        if (event.key === "Escape") {
          event.preventDefault();
          onBack();
        }
      }}
    />
  );
}
