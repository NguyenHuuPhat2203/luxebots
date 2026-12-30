import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { Sides } from "../chart_hit_test.ts";
import { COLOURS } from "../picture_marks.ts";
import { useDismiss } from "../shared.tsx";
import Icon from "./Icon.tsx";

const GAP = 10;

/** The box beside a part of a figure that was clicked: what can be changed of it (`children`), and the field that asks the
 *  agent about it. `at`: the part, in the window's pixels; the box stands under it, or over it, inside its parent. */
export default function PartBox(p: {
  label: string;
  at: Sides;
  onClose: () => void;
  /** `send`: to the agent now; else it is written down with the other notes */
  onAsk: (text: string, send: boolean) => void;
  children?: ReactNode;
}) {
  const box = useRef<HTMLElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const [text, setText] = useState("");
  const { at } = p;
  useDismiss(true, box, p.onClose);
  useLayoutEffect(() => {
    const el = box.current;
    const host = el?.offsetParent?.getBoundingClientRect();
    if (!el || !host) return;
    const [w, h] = [el.offsetWidth, el.offsetHeight];
    const under = at.bottom - host.top + GAP;
    const over = at.top - host.top - h - GAP;
    const top = under + h <= host.height - GAP ? under : over >= GAP ? over : host.height - h - GAP;
    const left = (at.left + at.right) / 2 - host.left - w / 2;
    setPlace({
      left: Math.max(GAP, Math.min(left, host.width - w - GAP)),
      top: Math.max(GAP, top),
    });
  }, [at]);
  return (
    <section
      className="part-box"
      ref={box}
      aria-label={p.label}
      style={place ?? { opacity: 0 }} // not hidden: its field takes the focus at once
    >
      <header>
        <b title={p.label}>{p.label}</b>
        <button
          type="button"
          className="ib"
          title="Close (Esc)"
          aria-label="Close"
          onClick={p.onClose}
        >
          <Icon name="x" />
        </button>
      </header>
      {p.children}
      <div className="part-ask">
        <textarea
          rows={1}
          aria-label={`Ask the agent about ${p.label}`}
          placeholder="Ask the agent about it"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (text.trim() !== "") p.onAsk(text.trim(), true);
          }}
        />
        <button
          type="button"
          className="ib"
          title="Send it to the agent"
          aria-label="Send it to the agent"
          disabled={text.trim() === ""}
          onClick={() => p.onAsk(text.trim(), true)}
        >
          <Icon name="arrow-up" />
        </button>
      </div>
      <button
        type="button"
        className="ghost"
        title="Keep it as a numbered note under the figure, to send several at once"
        onClick={() => p.onAsk(text.trim(), false)}
      >
        Add to my notes
      </button>
    </section>
  );
}

/** The words of a part, picked whole so that typing replaces them. Enter is the end of it, Shift+Enter a new line. */
export function Words(p: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  onDone: () => void;
  auto?: boolean;
}) {
  return (
    <textarea
      rows={1}
      // biome-ignore lint/a11y/noAutofocus: the human just clicked these words, to change them
      autoFocus={p.auto ?? true}
      aria-label={p.label}
      placeholder={p.label}
      value={p.value}
      onFocus={(e) => e.target.select()}
      onChange={(e) => p.onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
        e.preventDefault();
        p.onDone();
      }}
    />
  );
}

/** Colours to choose from, and any other. */
export function Colours(p: {
  now: string | null;
  of?: Readonly<Record<string, string>>;
  /** `going`: the human still slides over the colours, one thing to undo */
  onPick: (colour: string, going?: string) => void;
}) {
  const of = Object.entries(p.of ?? COLOURS);
  const now = p.now?.toLowerCase() ?? "";
  return (
    <fieldset className="part-colours" aria-label="Colour">
      {of.map(([name, c]) => (
        <button
          key={c}
          type="button"
          title={name}
          aria-label={name}
          aria-pressed={c === now}
          style={{ background: c }}
          onClick={() => p.onPick(c)}
        />
      ))}
      <input
        type="color"
        title="Another colour"
        aria-label="Another colour"
        value={/^#[0-9a-f]{6}$/.test(now) ? now : "#808080"}
        onChange={(e) => p.onPick(e.target.value, "colour")}
      />
    </fieldset>
  );
}

/** One of a few, as a row. */
export function Choice<T extends string>(p: {
  label: string;
  of: Readonly<Record<T, string>>;
  now: T;
  onPick: (v: T) => void;
}) {
  return (
    <fieldset className="seg" aria-label={p.label}>
      {(Object.entries(p.of) as [T, string][]).map(([v, name]) => (
        <label key={v}>
          <input
            type="radio"
            name={`part-${p.label}`}
            checked={p.now === v}
            onChange={() => p.onPick(v)}
          />
          {name}
        </label>
      ))}
    </fieldset>
  );
}
