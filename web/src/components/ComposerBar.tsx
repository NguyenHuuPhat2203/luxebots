import { useRef } from "react";
import { IMAGE_LIMITS, IMAGE_TYPES, imageFiles } from "../compose.ts";
import type { ModelPick } from "../types.ts";
import Icon from "./Icon.tsx";
import ModelPill from "./ModelPill.tsx";

/** The bar under the composer's field: attach images (the `+` button is the keyboard way in), the model and effort, and
 *  the round button, which is Send, or Stop while the turn runs and the field is empty (`denying`: Enter denies the
 *  waiting tool call and sends the text). */
export default function ComposerBar(p: {
  pick: ModelPick;
  onPick: (pick: ModelPick) => void;
  stop: boolean;
  denying: boolean;
  canSend: boolean;
  attach: (files: File[]) => void;
  onSend: () => void;
  onStop: () => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <div className="bar">
      <input
        ref={picker}
        type="file"
        hidden
        multiple
        accept={IMAGE_TYPES.join(",")}
        onChange={(e) => {
          p.attach(imageFiles(e.target.files));
          e.target.value = "";
        }}
      />
      <button
        type="button"
        className="ghost tool"
        aria-label="Attach images"
        title={IMAGE_LIMITS}
        onClick={() => picker.current?.click()}
      >
        <Icon name="plus" />
      </button>
      <ModelPill pick={p.pick} onPick={p.onPick} />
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
