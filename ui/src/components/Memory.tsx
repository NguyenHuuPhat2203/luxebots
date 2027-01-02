import { type ReactNode, useEffect, useRef, useState } from "react";
import type { MemoryBody } from "../../../src/core/wire.ts";
import { type CallResult, post, request } from "../api.ts";
import { useDismiss, useResource } from "../shared.tsx";
import { useNoteEditor } from "../useNoteEditor.ts";
import Icon from "./Icon.tsx";
import MemoryList from "./MemoryList.tsx";
import NoteEditor from "./NoteEditor.tsx";

type MemoryProps = { ping: object | null };

export default function Memory({ ping }: MemoryProps): ReactNode {
  const [isOpen, setIsOpen] = useState(false);
  const [refused, setRefused] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const memory = useResource<MemoryBody>(isOpen ? "/api/memory" : null);
  const applyChange = async (change: Promise<CallResult<unknown>>): Promise<boolean> => {
    const reply = await change;
    setRefused(reply.ok ? "" : reply.error);
    void memory.load();
    return reply.ok;
  };
  const editor = useNoteEditor({ loadMemory: memory.load, setRefused, applyChange });
  const close = (): void => {
    setIsOpen(false);
    editor.close();
    setRefused("");
  };
  useDismiss(isOpen, box, close);
  useEffect((): void => {
    if (ping) setIsOpen(true);
  }, [ping]);
  const forget = (id: number): void => void applyChange(post(`/api/memory/facts/${id}/forget`, {}));
  const drop = (id: number): void => {
    if (window.confirm(`Delete fact #${id} for good? Forget keeps it as history.`))
      void applyChange(request(`/api/memory/facts/${id}`, { method: "DELETE" }));
  };
  const error = refused || memory.error;
  return (
    <div className="popover" ref={box}>
      <button
        type="button"
        className="icon-button named"
        title="What the agents remember"
        aria-label="Agent memory"
        aria-expanded={isOpen}
        onClick={(): void => (isOpen ? close() : setIsOpen(true))}
      >
        <Icon name="book-open" />
        <span>Memory</span>
      </button>
      {isOpen && (
        <div className="popover-panel memory">
          <p className="popover-note">
            What the team remembers of this project: facts the agents and the gates recorded, and
            the auto memory's files.
          </p>
          {error && (
            <p className="popover-note" role="alert">
              {error}
            </p>
          )}
          {editor.note ? (
            <NoteEditor note={editor.note} editor={editor} />
          ) : (
            <MemoryList
              facts={memory.data?.facts ?? []}
              files={memory.data?.files ?? []}
              onForget={forget}
              onDrop={drop}
              onOpen={editor.setNote}
            />
          )}
        </div>
      )}
    </div>
  );
}
