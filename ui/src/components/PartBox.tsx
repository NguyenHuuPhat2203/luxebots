import {
  type ChangeEvent,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Sides } from "../chart_hit_test.ts";
import { COLOURS } from "../picture_marks.ts";
import { useDismiss } from "../shared.tsx";
import Icon from "./Icon.tsx";
import { focusOnMount } from "../rendering.ts";

const PART_BOX_GAP_PX: number = 10;
const FALLBACK_COLOUR: string = "#808080";
const COLOUR_UNDO_GROUP: string = "colour";

type Placement = { left: number; top: number };

function placeBeside(part: Sides, box: HTMLElement, host: DOMRect): Placement {
  const { offsetWidth: width, offsetHeight: height } = box;
  const under = part.bottom - host.top + PART_BOX_GAP_PX;
  const over = part.top - host.top - height - PART_BOX_GAP_PX;
  const fitsUnder = under + height <= host.height - PART_BOX_GAP_PX;
  let top = host.height - height - PART_BOX_GAP_PX;
  if (fitsUnder) top = under;
  else if (over >= PART_BOX_GAP_PX) top = over;
  const left = (part.left + part.right) / 2 - host.left - width / 2;
  const rightmost = host.width - width - PART_BOX_GAP_PX;
  return {
    left: Math.max(PART_BOX_GAP_PX, Math.min(left, rightmost)),
    top: Math.max(PART_BOX_GAP_PX, top),
  };
}

type PartBoxProps = {
  label: string;
  partSides: Sides;
  onClose: () => void;
  onSend: (text: string) => void;
  onKeep: (text: string) => void;
  children?: ReactNode;
};

type PartQuestionProps = Pick<PartBoxProps, "label" | "onSend" | "onKeep">;

function PartQuestion({ label, onSend, onKeep }: PartQuestionProps): ReactNode {
  const [text, setText] = useState("");
  const send = (): void => onSend(text.trim());
  return (
    <>
      <div className="part-ask">
        <textarea
          rows={1}
          aria-label={`Ask the agent about ${label}`}
          placeholder="Ask the agent about it"
          value={text}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>): void => setText(event.target.value)}
          onKeyDown={(event: ReactKeyboardEvent): void => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (text.trim() !== "") send();
          }}
        />
        <button
          type="button"
          className="icon-button"
          title="Send it to the agent"
          aria-label="Send it to the agent"
          disabled={text.trim() === ""}
          onClick={send}
        >
          <Icon name="arrow-up" />
        </button>
      </div>
      <button
        type="button"
        className="ghost"
        title="Keep it as a numbered note under the figure, to send several at once"
        onClick={(): void => onKeep(text.trim())}
      >
        Add to my notes
      </button>
    </>
  );
}

export default function PartBox(props: PartBoxProps): ReactNode {
  const { label, partSides, onClose, onSend, onKeep, children } = props;
  const box = useRef<HTMLElement>(null);
  const [place, setPlace] = useState<Placement | null>(null);
  useDismiss(true, box, onClose);
  useLayoutEffect(() => {
    const element = box.current;
    const host = element?.offsetParent?.getBoundingClientRect();
    if (!element || !host) return;
    setPlace(placeBeside(partSides, element, host));
  }, [partSides]);
  return (
    <section className="part-box" ref={box} aria-label={label} style={place ?? { opacity: 0 }}>
      <header>
        <b title={label}>{label}</b>
        <button
          type="button"
          className="icon-button"
          title="Close (Esc)"
          aria-label="Close"
          onClick={onClose}
        >
          <Icon name="x" />
        </button>
      </header>
      {children}
      <PartQuestion label={label} onSend={onSend} onKeep={onKeep} />
    </section>
  );
}

type PartTextFieldProps = {
  label: string;
  value: string;
  onChange: (text: string) => void;
  onDone: () => void;
  takesFocus?: boolean;
};

export function PartTextField(props: PartTextFieldProps): ReactNode {
  const { label, value, onChange, onDone, takesFocus = true } = props;
  return (
    <textarea
      rows={1}
      ref={takesFocus ? focusOnMount : undefined}
      aria-label={label}
      placeholder={label}
      value={value}
      onFocus={(event: ReactFocusEvent<HTMLTextAreaElement>): void => event.target.select()}
      onChange={(event: ChangeEvent<HTMLTextAreaElement>): void => onChange(event.target.value)}
      onKeyDown={(event: ReactKeyboardEvent): void => {
        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onDone();
      }}
    />
  );
}

type ColourPickerProps = {
  colour: string | null;
  palette?: Readonly<Record<string, string>>;
  onPick: (colour: string, undoGroup?: string) => void;
};

export function ColourPicker({ colour, palette, onPick }: ColourPickerProps): ReactNode {
  const chosen = colour?.toLowerCase() ?? "";
  return (
    <fieldset className="part-colours" aria-label="Colour">
      {Object.entries(palette ?? COLOURS).map(([name, value]) => (
        <button
          key={value}
          type="button"
          title={name}
          aria-label={name}
          aria-pressed={value === chosen}
          style={{ background: value }}
          onClick={(): void => onPick(value)}
        />
      ))}
      <input
        type="color"
        title="Another colour"
        aria-label="Another colour"
        value={/^#[0-9a-f]{6}$/.test(chosen) ? chosen : FALLBACK_COLOUR}
        onChange={(event: ChangeEvent<HTMLInputElement>): void =>
          onPick(event.target.value, COLOUR_UNDO_GROUP)
        }
      />
    </fieldset>
  );
}

type SegmentedChoiceProps<T extends string> = {
  label: string;
  options: Readonly<Record<T, string>>;
  chosen: T;
  onPick: (value: T) => void;
};

export function SegmentedChoice<T extends string>(props: SegmentedChoiceProps<T>): ReactNode {
  const { label, options, chosen, onPick } = props;
  return (
    <fieldset className="segmented" aria-label={label}>
      {(Object.entries(options) as [T, string][]).map(([value, name]) => (
        <label key={value}>
          <input
            type="radio"
            name={`part-${label}`}
            checked={chosen === value}
            onChange={(): void => onPick(value)}
          />
          {name}
        </label>
      ))}
    </fieldset>
  );
}
