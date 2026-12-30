import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import type { ModelChoice } from "../../../src/core/wire.ts";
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

/** One radio group of the popover: Up/Down move and choose, like native radios. `children` stand under the options. */
function Group(p: {
  title: string;
  options: { id: string; label: string; tag?: string; about?: string }[];
  value: string;
  set: (id: string) => void;
  children?: ReactNode;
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
          <span>
            {o.label}
            {o.tag && <small className="pill-tag">{o.tag}</small>}
            {o.about && <small>{o.about}</small>}
          </span>
          {o.id === p.value && <Icon name="check" />}
        </button>
      ))}
      {p.children}
    </div>
  );
}

/** The popover's height beside its lists: its foot, its padding and the gap to the pill. */
const FOOT = 74;

const row = (m: ModelChoice) => ({
  id: m.id,
  label: m.name,
  about: m.about,
  tag: m.alias === DEFAULTS.model ? "Default" : undefined,
});

/** The model and effort in one pill (`Sonnet 5.6 · medium`): a popover of two radio groups, the models as the machine's
 *  Claude Code offers them. */
export default function ModelPill(p: { pick: ModelPick; onPick: (pick: ModelPick) => void }) {
  const { body, models, load } = useModels();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [room, setRoom] = useState(0); // px over the pill, for the two lists
  const now = settled(p.pick);
  const picked = modelNamed(models, now.model);
  const older = models.filter((m) => m.alias === "");
  const [all, setAll] = useState(false); // the older versions are shown
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => {
    if (box.current?.contains(document.activeElement)) button.current?.focus();
    setOpen(false);
  };
  useDismiss(open, box, close);
  useEffect(() => {
    if (!open) return;
    void load(); // someone may have signed in, or Claude Code was updated
    box.current?.querySelector<HTMLElement>("[role=radio][aria-checked=true]")?.focus();
  }, [open, load]);
  const name = nameOfModel(models, now.model);
  const shown = all || (picked !== undefined && picked.alias === "") ? models : null;
  const efforts = effortsOf(models, p.pick);
  return (
    <div className="model-pill" ref={box}>
      <button
        type="button"
        className="ghost pill"
        ref={button}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Model and effort: ${name}, ${now.effort}`}
        onClick={(e) => {
          const top = e.currentTarget.closest(".chat")?.getBoundingClientRect().top ?? 0;
          setRoom(e.currentTarget.getBoundingClientRect().top - top - FOOT);
          setOpen(!open);
        }}
      >
        {name}
        {efforts.length > 0 && <span>· {now.effort}</span>}
        <Icon name="chevron-down" />
      </button>
      {open && (
        <div
          className="pill-pop"
          role="dialog"
          aria-label="Model and effort"
          style={{ "--room": `${Math.max(150, Math.min(460, room))}px` } as CSSProperties}
        >
          <div className="pill-groups">
            <Group
              title="Model"
              options={[
                { id: AUTO, label: "Auto", about: "luxebots picks for each message" },
                ...(shown ?? models.filter((m) => m.alias !== "")).map(row),
              ]}
              value={picked?.id ?? now.model}
              set={(id) => p.onPick(withModel(models, p.pick, id))}
            >
              {older.length > 0 && shown === null && (
                <button type="button" className="pill-more" onClick={() => setAll(true)}>
                  Older versions
                  <Icon name="chevron-down" />
                </button>
              )}
            </Group>
            {efforts.length > 0 && (
              <Group
                title="Effort"
                options={efforts.map((id) => ({ id, label: id }))}
                value={now.effort}
                set={(effort) => p.onPick(withEffort(p.pick, effort))}
              />
            )}
          </div>
          {body && (
            <div className="pill-from">
              <span role={body.why ? "alert" : undefined}>
                {body.why || `From Claude Code ${body.version ?? ""}, asked ${since(body.at)}`}
              </span>
              <button
                type="button"
                className="ib"
                title="Ask again"
                aria-label="Ask Claude Code again"
                disabled={asking}
                onClick={() => {
                  setAsking(true);
                  void load(true).finally(() => setAsking(false));
                }}
              >
                <Icon name="refresh-cw" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const since = (at: number) => {
  const t = timeAgo(at);
  return t === "now" ? "just now" : `${t} ago`;
};
