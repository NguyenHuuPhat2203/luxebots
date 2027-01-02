import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { desktop } from "../desktop.ts";
import { useDismiss } from "../shared.tsx";
import Icon from "./Icon.tsx";
import { focusOnMount } from "../rendering.ts";

type AddProjectProps = {
  pick: (repo: string) => Promise<boolean>;
  refused: string;
  clear: () => void;
};

export default function AddProject({ pick, refused, clear }: AddProjectProps): ReactNode {
  const [isOpen, setIsOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const shut = (): void => {
    setIsOpen(false);
    clear();
  };
  useDismiss(isOpen || refused !== "", box, shut);
  const add = async (): Promise<void> => {
    if (!desktop) {
      setIsOpen(!isOpen);
      return;
    }
    const folder = await desktop.pickFolder();
    if (folder !== null) void pick(folder);
  };
  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const typed = String(new FormData(event.currentTarget).get("folder") ?? "").trim();
    if (typed && (await pick(typed))) shut();
  };
  return (
    <div className="popover add" ref={box}>
      <button
        type="button"
        className="icon-button"
        title="Add a project"
        aria-label="Add a project"
        aria-expanded={isOpen}
        onClick={add}
      >
        <Icon name="plus" />
      </button>
      {(isOpen || refused) && (
        <div className="popover-panel">
          {isOpen && (
            <form onSubmit={submit}>
              <input
                name="folder"
                ref={focusOnMount}
                aria-label="Folder path"
                placeholder="Full path of a folder"
                spellCheck={false}
                autoComplete="off"
              />
              <button type="submit" className="primary">
                Open
              </button>
            </form>
          )}
          {refused && (
            <p className="note" role="alert">
              {refused}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
