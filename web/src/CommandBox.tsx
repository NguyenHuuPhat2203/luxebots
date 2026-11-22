import { useEffect, useId, useRef, useState } from "react";
import type { FeatureSummary } from "../../src/wire.ts";
import Icon from "./Icon";
import { ROLES } from "./types";

/** Commands whose arguments are a choice (`/login` and `/settings` are tabs of Settings now): picking one in the palette opens this box, one
 *  list per step (↑↓, Enter, Esc back) like a CLI menu. Each path ends in one plain command. */
export const BOXES = ["/agents", "/delete", "/approve", "/reject"] as const;
export type Box = (typeof BOXES)[number];

/** `run` is sent when picked; `next` opens the next step (both: send, then ask more). */
type Opt = { label: string; hint?: string; run?: string; next?: Step };
type Step = {
  title: string;
  options?: Opt[];
  input?: { placeholder: string; secret?: boolean; run: (v: string) => string };
};

/** A feature waiting at a gate, as listed by GET /api/features. */
export type Waiting = { id: string } & NonNullable<FeatureSummary["waiting"]>;
const slip = (w: Waiting) => [w.id, w.gate, w.task_id].filter(Boolean).join(" · ");

function first(box: Box, features: string[], waiting: Waiting[]): Step {
  switch (box) {
    case "/agents":
      return {
        title: "agents",
        options: [
          { label: "list", hint: "custom personas in .luxebots/agents/", run: "/agents" },
          {
            label: "copy a template",
            hint: "duplicate a built-in persona to edit",
            next: {
              title: "role",
              options: ROLES.map((r) => ({ label: r, run: `/agents copy ${r}` })),
            },
          },
        ],
      };
    case "/approve":
      return {
        title: waiting.length ? "feature to approve" : "no feature is waiting for a decision",
        options: waiting.map((w) => ({ label: slip(w), run: `/approve ${w.id}` })),
      };
    case "/reject":
      return {
        title: waiting.length ? "feature to send back" : "no feature is waiting for a decision",
        options: waiting.map((w) => ({
          label: slip(w),
          next: {
            title: "what to change",
            input: { placeholder: "what to change", run: (v) => `/reject ${w.id} ${v}` },
          },
        })),
      };
    case "/delete":
      return {
        title: "feature to wipe and restart",
        options: features.map((f) => ({ label: f, run: `/delete ${f}` })),
      };
  }
}

export default function CommandBox(p: {
  box: Box;
  features: string[];
  waiting: Waiting[];
  run: (text: string) => void;
  close: () => void;
}) {
  const [stack, setStack] = useState<{ label: string; step: Step }[]>(() => [
    { label: p.box, step: first(p.box, p.features, p.waiting) },
  ]);
  const [cur, setCur] = useState(0);
  const [value, setValue] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const { step } = stack[stack.length - 1];
  const opts = step.options ?? [];
  useEffect(() => {
    if (!step.input) (list.current ?? box.current)?.focus();
  }, [step]); // the list takes the keys; its Escape and Enter bubble to the box

  const back = () => {
    setCur(0);
    setValue("");
    if (stack.length > 1) setStack(stack.slice(0, -1));
    else p.close();
  };
  const choose = (o: Opt) => {
    if (o.run) p.run(o.run);
    if (!o.next) return p.close();
    setStack([...stack, { label: o.label, step: o.next }]);
    setCur(0);
  };
  const submit = () => {
    const v = value.trim();
    if (!v || !step.input) return;
    p.run(step.input.run(v));
    p.close();
  };

  return (
    <div
      className="cmdbox"
      role="dialog"
      aria-label={p.box}
      tabIndex={-1}
      ref={box}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          back();
          return;
        }
        if (step.input || !opts.length) return;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setCur((cur + 1) % opts.length);
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setCur((cur + opts.length - 1) % opts.length);
        }
        if (e.key === "Enter") {
          e.preventDefault();
          choose(opts[cur]);
        }
      }}
    >
      <div className="head">
        <b>{stack.map((s) => s.label).join(" › ")}</b>
        <span>{step.title}</span>
      </div>
      {step.input ? (
        <input
          // biome-ignore lint/a11y/noAutofocus: the box opens on the human's choice and its one field takes focus
          autoFocus
          type={step.input.secret ? "password" : "text"}
          autoComplete="off"
          placeholder={step.input.placeholder}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          aria-label={step.title}
        />
      ) : opts.length ? (
        <ul
          className="picks"
          // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the listbox pattern on a list: the box's own onKeyDown moves the choice
          role="listbox"
          tabIndex={0}
          ref={list}
          aria-label={step.title}
          aria-activedescendant={`${id}-${cur}`}
        >
          {opts.map((o, i) => (
            // biome-ignore lint/a11y/useFocusableInteractive: options are not tab stops, the box's keys choose
            <li
              key={o.label}
              id={`${id}-${i}`}
              // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: an option of that listbox
              role="option"
              aria-selected={i === cur}
              className={i === cur ? "cur" : ""}
              onMouseEnter={() => setCur(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(o);
              }}
            >
              <b>{o.label}</b>
              {o.hint && <span>{o.hint}</span>}
              {o.next && (
                <i className="more">
                  <Icon name="chevron-right" />
                </i>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>Nothing to choose.</p>
      )}
      <div className="keys">
        {step.input ? "Enter send" : "↑↓ move · Enter choose"} · Esc{" "}
        {stack.length > 1 ? "back" : "close"}
      </div>
    </div>
  );
}
