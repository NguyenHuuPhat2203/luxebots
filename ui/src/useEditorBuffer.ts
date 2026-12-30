import { useEffect, useState } from "react";
import { bufferOf, isClean, openBuffer, reloadFromDisk } from "./editor_buffers.ts";
import { unsaved } from "./unsaved_text.ts";
import type { MonacoEditor } from "./useMonacoEditor.ts";
import type { OnDisk } from "./useFileOnDisk.ts";

export type BufferState = {
  dirty: boolean;
  setDirty: (dirty: boolean) => void;
  theirs: OnDisk | null;
  setTheirs: (theirs: OnDisk | null) => void;
};

type EditorBufferArguments = {
  id: string;
  file: string;
  monaco: MonacoEditor | null;
  disk: OnDisk | null;
  settle: (text: string) => void;
};

export function useEditorBuffer({
  id,
  file,
  monaco,
  disk,
  settle,
}: EditorBufferArguments): BufferState {
  const [theirs, setTheirs] = useState<OnDisk | null>(null);
  const [dirty, setDirty] = useState((): boolean => unsaved.get(id) !== undefined);
  useEffect((): void => {
    if (!monaco || !disk) return;
    const { kit, editor } = monaco;
    let buffer = bufferOf(id);
    if (!buffer) buffer = openBuffer(kit, id, file, disk);
    else if (disk.hash !== buffer.base && isClean(buffer)) reloadFromDisk(id, buffer, disk);
    setTheirs(disk.hash === buffer.base ? null : disk);
    setDirty(!isClean(buffer));
    settle(buffer.model.getValue());
    if (editor.getModel() === buffer.model) return;
    editor.setModel(buffer.model);
    if (buffer.view) editor.restoreViewState(buffer.view);
    editor.focus();
  }, [monaco, disk, id, file, settle]);
  return { dirty, setDirty, theirs, setTheirs };
}
