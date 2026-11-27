import { useEffect, useRef, useState } from "react";
import Icon from "./Icon";
import { useDismiss } from "../shared";
import { EFFORTS, MODELS, type ModelPick } from "../types";

const MODEL_IDS = ["auto", ...MODELS.map((m) => m.id)];
const labelOf = (id: string) => MODELS.find((m) => m.id === id)?.label ?? id;

/** One radio group of the popover: Up/Down move and choose, like native radios. */
function Group(p: {
  title: string;
  options: { id: string; label: string }[];
  value: string;
  set: (id: string) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={p.title}
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const radios = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[role=radio]"));
        const at = radios.indexOf(document.activeElement as HTMLElement);
        const d = e.key === "ArrowDown" ? 1 : -1;
        radios[(at + d + radios.length) % radios.length]?.click();
        radios[(at + d + radios.length) % radios.length]?.focus();
      }}
    >
      <span className="pill-title">{p.title}</span>
      {p.options.map((o) => (
        // biome-ignore lint/a11y/useSemanticElements: a button that is a radio, so the popover keeps one look and roving focus
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={o.id === p.value}
          tabIndex={o.id === p.value ? 0 : -1}
          onClick={() => p.set(o.id)}
        >
          {o.label}
          {o.id === p.value && <Icon name="check" />}
        </button>
      ))}
    </div>
  );
}

/** The model and effort in one pill (`sonnet 5.5 high`, or `auto` when both are): a popover of two radio groups. */
export default function ModelPill(p: { pick: ModelPick; onPick: (pick: ModelPick) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => {
    if (box.current?.contains(document.activeElement)) button.current?.focus();
    setOpen(false);
  };
  useDismiss(open, box, close);
  useEffect(() => {
    if (open) box.current?.querySelector<HTMLElement>("[role=radio][aria-checked=true]")?.focus();
  }, [open]);
  const auto = p.pick.model === "auto" && p.pick.effort === "auto";
  return (
    <div className="model-pill" ref={box}>
      <button
        type="button"
        className="ghost pill"
        ref={button}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Model and effort: ${auto ? "auto" : `${labelOf(p.pick.model)}, ${p.pick.effort}`}`}
        onClick={() => setOpen(!open)}
      >
        {auto ? (
          "auto"
        ) : (
          <>
            {labelOf(p.pick.model)}
            <span>· {p.pick.effort}</span>
          </>
        )}
        <Icon name="chevron-down" />
      </button>
      {open && (
        <div className="pill-pop" role="dialog" aria-label="Model and effort">
          <Group
            title="Model"
            options={MODEL_IDS.map((id) => ({ id, label: labelOf(id) }))}
            value={p.pick.model}
            set={(model) => p.onPick({ ...p.pick, model })}
          />
          <Group
            title="Effort"
            options={EFFORTS.map((id) => ({ id, label: id }))}
            value={p.pick.effort}
            set={(effort) => p.onPick({ ...p.pick, effort })}
          />
        </div>
      )}
    </div>
  );
}
