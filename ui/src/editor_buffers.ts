import type { monaco as Monaco } from "./monaco.ts";
import { type Unsaved, unsaved } from "./unsaved_text.ts";

export type MonacoModule = typeof Monaco;
export type Editor = Monaco.editor.IStandaloneCodeEditor;
export type Buffer = {
  model: Monaco.editor.ITextModel;
  base: string;
  clean: number;
  view: Monaco.editor.ICodeEditorViewState | null;
};
type DiskText = { text: string; hash: string };

const NEVER_CLEAN_VERSION: number = -1;

let loadingEditorKit: Promise<MonacoModule> | null = null;
export const editorKit = (): Promise<MonacoModule> => {
  loadingEditorKit ??= import("./monaco.ts").then((module): MonacoModule => module.monaco);
  return loadingEditorKit;
};

const openBuffers: Map<string, Buffer> = new Map<string, Buffer>();
export const bufferOf = (id: string): Buffer | undefined => openBuffers.get(id);

export const withLfEndings = (text: string): string => text.replaceAll("\r\n", "\n");

export const isClean = (buffer: Buffer): boolean =>
  buffer.model.getAlternativeVersionId() === buffer.clean;

export function openBuffer(monaco: MonacoModule, id: string, file: string, disk: DiskText): Buffer {
  const kept: Unsaved | undefined = unsaved.get(id);
  const model: Monaco.editor.ITextModel = monaco.editor.createModel(
    kept?.text ?? disk.text,
    undefined,
    monaco.Uri.from({ scheme: "luxebots", path: `/${id}/${file}` }),
  );
  const buffer: Buffer = {
    model,
    base: disk.hash,
    clean: model.getAlternativeVersionId(),
    view: null,
  };
  if (kept && kept.text !== withLfEndings(disk.text))
    Object.assign(buffer, { base: kept.base, clean: NEVER_CLEAN_VERSION });
  else unsaved.drop(id);
  openBuffers.set(id, buffer);
  return buffer;
}

export function reloadFromDisk(id: string, buffer: Buffer, disk: DiskText): void {
  buffer.model.setValue(disk.text);
  buffer.base = disk.hash;
  buffer.clean = buffer.model.getAlternativeVersionId();
  unsaved.drop(id);
}

export function closeBuffer(id: string): void {
  openBuffers.get(id)?.model.dispose();
  openBuffers.delete(id);
  unsaved.drop(id);
}
