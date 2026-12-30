import {
  type ChangeEvent,
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useState,
} from "react";
import { focusOnMount } from "../rendering.ts";

type NameFormProps = {
  label: string;
  start: string;
  submitLabel: string;
  submit: (name: string) => Promise<string>;
  onClose: () => void;
};

function selectName(input: HTMLInputElement, path: string): void {
  const nameStart = path.lastIndexOf("/") + 1;
  const dot = path.lastIndexOf(".");
  input.setSelectionRange(nameStart, dot > nameStart ? dot : path.length);
}

export function NameForm({ label, start, submitLabel, submit, onClose }: NameFormProps): ReactNode {
  const [name, setName] = useState(start);
  const [refusal, setRefusal] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const refused = await submit(name);
    setBusy(false);
    if (refused) setRefusal(refused);
    else onClose();
  };
  return (
    <form
      className="file-name-form"
      onSubmit={(event: FormEvent): void => {
        event.preventDefault();
        void send();
      }}
      onKeyDown={(event: KeyboardEvent): void => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
    >
      <label>
        {label}
        <input
          type="text"
          ref={focusOnMount}
          spellCheck={false}
          placeholder="for example notes/plan.md"
          value={name}
          onChange={(event: ChangeEvent<HTMLInputElement>): void => setName(event.target.value)}
          onFocus={(event: FocusEvent<HTMLInputElement>): void => selectName(event.target, start)}
        />
      </label>
      {refusal && (
        <p className="file-failed" role="alert">
          {refusal}
        </p>
      )}
      <div>
        <button type="submit" className="primary" disabled={busy || name.trim() === ""}>
          {submitLabel}
        </button>
        <button type="button" className="ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
