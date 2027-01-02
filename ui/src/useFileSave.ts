import { useState } from "react";
import { jsonInit, request } from "./api.ts";
import { bufferOf, isClean, reloadFromDisk } from "./editor_buffers.ts";
import { textOf } from "./editor_text.ts";
import { unsaved } from "./unsaved_text.ts";
import type { BufferState } from "./useEditorBuffer.ts";
import type { MonacoEditor } from "./useMonacoEditor.ts";
import type { FileOnDisk, OnDisk } from "./useFileOnDisk.ts";
import { fileAt } from "./useFileText.ts";

const CONFLICT_STATUS = 409;

export type FileSave = {
  saving: boolean;
  failed: string;
  setFailed: (failed: string) => void;
  save: (over?: OnDisk | null) => Promise<void>;
  showTheirs: () => void;
};

type FileSaveArguments = {
  id: string;
  chat: string;
  file: string;
  monaco: MonacoEditor | null;
  disk: FileOnDisk;
  buffer: BufferState;
  settle: (text: string) => void;
};

export function useFileSave({
  id,
  chat,
  file,
  monaco,
  disk,
  buffer,
  settle,
}: FileSaveArguments): FileSave {
  const [failed, setFailed] = useState("");
  const [saving, setSaving] = useState(false);
  const { theirs, setTheirs, setDirty } = buffer;
  const save = async (over: OnDisk | null = null): Promise<void> => {
    const open = bufferOf(id);
    const isBlocked = saving || (theirs && !over);
    if (!monaco || !open || isBlocked || (isClean(open) && !over)) return;
    setSaving(true);
    const version = open.model.getAlternativeVersionId();
    const text = textOf(monaco.kit, open);
    const reply = await request<{ hash: string }>(
      fileAt("file", chat, file),
      jsonInit("PUT", { text, base: over?.hash ?? open.base }),
    );
    setSaving(false);
    if (!reply.ok) {
      if (reply.status === CONFLICT_STATUS) disk.reload();
      else setFailed(reply.error);
      return;
    }
    Object.assign(open, { base: reply.body.hash, clean: version });
    setTheirs(null);
    setFailed("");
    setDirty(!isClean(open));
    if (isClean(open)) unsaved.drop(id);
    else {
      const { base } = open;
      unsaved.put(id, () => ({ text: textOf(monaco.kit, open), base }));
    }
    disk.setDisk({ text, hash: open.base });
  };
  const showTheirs = (): void => {
    const open = bufferOf(id);
    if (!open || !theirs) return;
    reloadFromDisk(id, open, theirs);
    settle(theirs.text);
    setTheirs(null);
    setDirty(false);
  };
  return { saving, failed, setFailed, save, showTheirs };
}
