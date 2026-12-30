import { useRef } from "react";
import { ATTACH_LIMITS, ATTACH_TYPES, attachable } from "../composer.ts";
import type { Mode, ModelPick } from "../types.ts";
import Icon from "./Icon.tsx";
import ModelPill from "./ModelPill.tsx";

const MODES: readonly [Mode, string][] = [
  ["one", "One agent"],
  ["analysis", "Analysis"],
  ["team", "Whole team"],
];

/** The bar under the composer's field: attach images and PDFs (the paper clip is the keyboard way in), the model and effort, for a
 *  new task who it goes to (`start`), and
 *  the round button, which is Send, or Stop while the turn runs and the field is empty (`denying`: Enter denies the
 *  waiting tool call and sends the text). */
export default function ComposerBar(p: {
  pick: ModelPick;
  onPick: (pick: ModelPick) => void;
  start: { mode: Mode; onMode: ((mode: Mode) => void) | null } | null;
  stop: boolean;
  denying: boolean;
  canSend: boolean;
  attach: (files: File[]) => void;
  onSend: () => void;
  onStop: () => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const { mode, onMode = null } = p.start ?? {};
  return (
    <div className="bar">
      <input
        ref={picker}
        type="file"
        hidden
        multiple
        accept={ATTACH_TYPES.join(",")}
        onChange={(e) => {
          p.attach(attachable(e.target.files));
          e.target.value = "";
        }}
      />
      <button
        type="button"
        className="ghost tool"
        aria-label="Attach images or PDFs"
        title={ATTACH_LIMITS}
        onClick={() => picker.current?.click()}
      >
        <Icon name="paperclip" />
      </button>
      <ModelPill pick={p.pick} onPick={p.onPick} />
      {onMode && (
        <fieldset className="seg" aria-label="Who works on it">
          {MODES.map(([id, label]) => (
            <label key={id}>
              <input type="radio" name="mode" checked={mode === id} onChange={() => onMode(id)} />
              {label}
            </label>
          ))}
        </fieldset>
      )}
      <button
        type="button"
        className={p.stop ? "round stop" : "round"}
        aria-label={p.stop ? "Stop" : p.denying ? "Deny and send message" : "Send"}
        title={p.denying ? "Deny and send message (Enter)" : undefined}
        disabled={!p.stop && !p.canSend}
        onClick={p.stop ? p.onStop : p.onSend}
      >
        <Icon name={p.stop ? "square" : "arrow-up"} />
      </button>
    </div>
  );
}
