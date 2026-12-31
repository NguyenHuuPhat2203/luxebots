import { type ChangeEvent, type ReactNode, useRef } from "react";
import { ATTACH_LIMITS, ATTACH_TYPES, attachable } from "../composer.ts";
import type { TaskPick } from "../agent_pick.ts";
import type { ModelPick } from "../types.ts";
import Icon from "./Icon.tsx";
import ModelPill from "./ModelPill.tsx";
import WhoPicker from "./WhoPicker.tsx";

type ComposerBarProps = {
  pick: ModelPick;
  onPick: (pick: ModelPick) => void;
  start: { task: TaskPick; onTask: ((task: TaskPick) => void) | null } | null;
  stop: boolean;
  denying: boolean;
  canSend: boolean;
  attach: (files: File[]) => void;
  onSend: () => void;
  onStop: () => void;
};

function sendLabel(stop: boolean, denying: boolean): string {
  if (stop) return "Stop";
  return denying ? "Deny and send message" : "Send";
}

export default function ComposerBar({
  pick,
  onPick,
  start,
  stop,
  denying,
  canSend,
  attach,
  onSend,
  onStop,
}: ComposerBarProps): ReactNode {
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <div className="bar">
      <input
        ref={fileInput}
        type="file"
        hidden
        multiple
        accept={ATTACH_TYPES.join(",")}
        onChange={(event: ChangeEvent<HTMLInputElement>): void => {
          attach(attachable(event.target.files));
          event.target.value = "";
        }}
      />
      <button
        type="button"
        className="ghost tool"
        aria-label="Attach images or PDFs"
        title={ATTACH_LIMITS}
        onClick={(): void => fileInput.current?.click()}
      >
        <Icon name="paperclip" />
      </button>
      <ModelPill pick={pick} onPick={onPick} />
      {start?.onTask && <WhoPicker task={start.task} onTask={start.onTask} />}
      <button
        type="button"
        className={stop ? "round stop" : "round"}
        aria-label={sendLabel(stop, denying)}
        title={denying ? "Deny and send message (Enter)" : undefined}
        disabled={!stop && !canSend}
        onClick={stop ? onStop : onSend}
      >
        <Icon name={stop ? "square" : "arrow-up"} />
      </button>
    </div>
  );
}
