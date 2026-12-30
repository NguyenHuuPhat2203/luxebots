import { type RefObject, useCallback, useEffect, useMemo, useRef } from "react";
import type { LineNote } from "./change_view.ts";
import { bufferOf, type Editor, isClean } from "./editor_buffers.ts";
import { textOf } from "./editor_text.ts";
import {
  drawNoteDots,
  movedNotes,
  type NoteDots,
  type PlacedNote,
  placedNotes,
  plusAt,
} from "./note_gutter.ts";
import { unsaved } from "./unsaved_text.ts";
import type { MonacoEditor } from "./useMonacoEditor.ts";
import type { OnDisk } from "./useFileOnDisk.ts";

export type NoteGutterArguments = {
  id: string;
  file: string;
  monaco: MonacoEditor | null;
  disk: OnDisk | null;
  notesHere: LineNote[];
  keep: (next: (notes: LineNote[]) => LineNote[]) => void;
  add: (
    file: string,
    row: { kind: "context"; text: string; side: "now"; lineNumber: number },
    position: number,
  ) => void;
  onChange: () => void;
  onTyped: (isUnsaved: boolean) => void;
};

type Live = Pick<NoteGutterArguments, "notesHere" | "onChange" | "onTyped">;
type Wiring = {
  id: string;
  monaco: MonacoEditor;
  live: RefObject<Live>;
  dots: RefObject<NoteDots | null>;
  keep: NoteGutterArguments["keep"];
  write: (line: number) => void;
};

function onTyping({ id, monaco, live, dots, keep }: Wiring, clearPlus: () => void): void {
  const buffer = bufferOf(id);
  if (!buffer) return;
  clearPlus();
  const clean = isClean(buffer);
  live.current.onTyped(!clean);
  if (clean) unsaved.drop(id);
  else {
    if (!unsaved.has(id)) live.current.onChange();
    const { base } = buffer;
    unsaved.put(id, () => ({ text: textOf(monaco.kit, buffer), base }));
  }
  const lineText = (line: number): string => buffer.model.getLineContent(line);
  keep((notes: LineNote[]) => movedNotes(dots.current, notes, lineText) ?? notes);
}

function wireGutter(wiring: Wiring): () => void {
  const { monaco, live, dots, write } = wiring;
  const { editor, kit } = monaco;
  const plus = editor.createDecorationsCollection();
  const margin = kit.editor.MouseTargetType.GUTTER_GLYPH_MARGIN;
  const typed = (): void => onTyping(wiring, (): void => plus.clear());
  const listeners = [
    editor.onMouseMove((event): void => {
      const line = event.target.position?.lineNumber;
      const taken = live.current.notesHere.some((note) => note.lineNumber === line);
      plus.set(line === undefined || taken ? [] : [plusAt(kit, line)]);
    }),
    editor.onMouseLeave((): void => plus.clear()),
    editor.onMouseDown((event): void => {
      if (event.target.type === margin && event.target.position)
        write(event.target.position.lineNumber);
    }),
    editor.addAction({
      id: "luxebots.note",
      label: "Write a note on this line for the agent",
      contextMenuGroupId: "navigation",
      run: (runner: Pick<Editor, "getPosition">): void =>
        write(runner.getPosition()?.lineNumber ?? 1),
    }),
    editor.onDidChangeModelContent((event): void => {
      if (!event.isFlush) queueMicrotask(typed);
    }),
  ];
  return (): void => {
    for (const listener of listeners) listener.dispose();
    dots.current = null;
  };
}

export function useNoteGutter({
  id,
  file,
  monaco,
  disk,
  notesHere,
  keep,
  add,
  onChange,
  onTyped,
}: NoteGutterArguments): (line: number) => void {
  const live = useRef<Live>({ notesHere, onChange, onTyped });
  live.current = { notesHere, onChange, onTyped };
  const dots = useRef<NoteDots>(null);
  const write = useCallback(
    (line: number): void => {
      const model = monaco?.editor.getModel();
      if (!model || line > model.getLineCount()) return;
      const text = ` ${model.getLineContent(line)}`;
      add(file, { kind: "context", text, side: "now", lineNumber: line }, line - 1);
    },
    [monaco, add, file],
  );
  const places = notesHere.map((note) => `${note.id}:${note.lineNumber}`).join();
  const placed = useMemo((): PlacedNote[] => placedNotes(places), [places]);
  useEffect((): void => {
    if (!monaco || !disk) return;
    dots.current ??= { ids: [], drawn: monaco.editor.createDecorationsCollection() };
    drawNoteDots(monaco.kit, dots.current, placed);
  }, [monaco, disk, placed]);
  useEffect((): (() => void) | undefined => {
    if (!monaco) return;
    return wireGutter({ id, monaco, live, dots, keep, write });
  }, [monaco, id, keep, write]);
  return write;
}
