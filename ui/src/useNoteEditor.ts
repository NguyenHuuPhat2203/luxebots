import { useState } from "react";
import type { MemoryBody, NoteVersion } from "../../src/core/wire.ts";
import { type CallResult, jsonInit, post, request } from "./api.ts";

export type OpenNote = { name: string; text: string; base: string | null };
type MemoryFile = MemoryBody["files"][number];
type CurrentNote = { isAnswered: true; file: MemoryFile | undefined } | { isAnswered: false };

export type NoteEditorDependencies = {
  loadMemory: () => Promise<void>;
  setRefused: (reason: string) => void;
  applyChange: (change: Promise<CallResult<unknown>>) => Promise<boolean>;
};

export const noteUrl = (name: string): string => `/api/memory/${encodeURIComponent(name)}`;

async function fetchCurrentNote(
  name: string,
  setRefused: (reason: string) => void,
): Promise<CurrentNote> {
  const reply = await request<MemoryBody>("/api/memory");
  if (!reply.ok) {
    setRefused(reply.error);
    return { isAnswered: false };
  }
  const file = reply.body.files.find((entry: MemoryFile): boolean => entry.name === name);
  return { isAnswered: true, file };
}

async function removeNote(
  note: OpenNote,
  applyChange: NoteEditorDependencies["applyChange"],
): Promise<boolean> {
  if (!window.confirm(`Delete ${note.name}? The agents will forget it.`)) return false;
  return applyChange(
    request(`${noteUrl(note.name)}?base=${note.base ?? ""}`, { method: "DELETE" }),
  );
}

async function restoreNote(
  name: string,
  version: NoteVersion,
  applyChange: NoteEditorDependencies["applyChange"],
): Promise<boolean> {
  const warning = `${name} did not exist before this version: restoring deletes it.`;
  if (version.before === null && !window.confirm(warning)) return false;
  return applyChange(post(`${noteUrl(name)}/restore`, { n: version.n }));
}

export type NoteEditor = NoteState & {
  save: (base: string | null) => Promise<void>;
  reload: () => Promise<void>;
  overwrite: () => Promise<void>;
  remove: () => Promise<void>;
  restore: (version: NoteVersion) => Promise<void>;
};

type NoteState = {
  note: OpenNote | null;
  setNote: (note: OpenNote | null) => void;
  hasClash: boolean;
  setHasClash: (hasClash: boolean) => void;
  draft: string | null;
  setDraft: (draft: string | null) => void;
  isHistoryShown: boolean;
  setIsHistoryShown: (isShown: boolean) => void;
  close: () => void;
};

function useNoteState(): NoteState {
  const [note, setNote] = useState<OpenNote | null>(null);
  const [hasClash, setHasClash] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [isHistoryShown, setIsHistoryShown] = useState(false);
  const close = (): void => {
    setNote(null);
    setHasClash(false);
    setDraft(null);
    setIsHistoryShown(false);
  };
  return {
    note,
    setNote,
    hasClash,
    setHasClash,
    draft,
    setDraft,
    isHistoryShown,
    setIsHistoryShown,
    close,
  };
}

export function useNoteEditor({
  loadMemory,
  setRefused,
  applyChange,
}: NoteEditorDependencies): NoteEditor {
  const state = useNoteState();
  const { note, close } = state;
  const save = async (base: string | null): Promise<void> => {
    if (!note) return;
    const reply = await request(noteUrl(note.name), jsonInit("PUT", { text: note.text, base }));
    const isClash = !reply.ok && reply.status === 409;
    state.setHasClash(isClash);
    setRefused(reply.ok || isClash ? "" : reply.error);
    void loadMemory();
    if (reply.ok) close();
  };
  const reload = async (): Promise<void> => {
    if (!note) return;
    const current = await fetchCurrentNote(note.name, setRefused);
    if (!current.isAnswered) return;
    state.setDraft(note.text);
    state.setNote({
      name: note.name,
      text: current.file?.text ?? "",
      base: current.file?.hash ?? null,
    });
    state.setHasClash(false);
    void loadMemory();
  };
  const overwrite = async (): Promise<void> => {
    if (!note) return;
    const current = await fetchCurrentNote(note.name, setRefused);
    if (current.isAnswered) await save(current.file?.hash ?? null);
  };
  const remove = async (): Promise<void> => {
    if (note && (await removeNote(note, applyChange))) close();
  };
  const restore = async (version: NoteVersion): Promise<void> => {
    if (note && (await restoreNote(note.name, version, applyChange))) close();
  };
  return { ...state, save, reload, overwrite, remove, restore };
}
