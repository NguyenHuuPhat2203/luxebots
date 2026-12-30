// The texts open in the file tabs: Monaco's model of each (the text, its undo) lives as long as its tab, the editor only while
// the tab is shown.
import type { monaco as Monaco } from "./monaco.ts";
import { unsaved } from "./unsaved_text.ts";

export type MonacoModule = typeof Monaco;
export type Editor = Monaco.editor.IStandaloneCodeEditor;
/** `base`: the hash of the text on the disk it was made from; `clean`: the version of the model that is that text. */
export type Buffer = {
  model: Monaco.editor.ITextModel;
  base: string;
  clean: number;
  view: Monaco.editor.ICodeEditorViewState | null;
};

let kit: Promise<MonacoModule> | null = null;
/** Monaco, loaded once. */
export const editorKit = (): Promise<MonacoModule> => {
  kit ??= import("./monaco.ts").then((m) => m.monaco);
  return kit;
};

const openBuffers = new Map<string, Buffer>();
export const bufferOf = (id: string) => openBuffers.get(id);

/** The text as it is typed and compared: every line ends in LF. */
export const withLfEndings = (text: string) => text.replaceAll("\r\n", "\n");

export const isClean = (b: Buffer) => b.model.getAlternativeVersionId() === b.clean;

/** The buffer of a file just opened: what was typed and not saved, else its text on the disk (`now`). */
export function openBuffer(
  monaco: MonacoModule,
  id: string,
  file: string,
  now: { text: string; hash: string },
): Buffer {
  const kept = unsaved.get(id);
  const model = monaco.editor.createModel(
    kept?.text ?? now.text,
    undefined, // the language goes by the file's name
    monaco.Uri.from({ scheme: "luxebots", path: `/${id}/${file}` }),
  );
  const b: Buffer = { model, base: now.hash, clean: model.getAlternativeVersionId(), view: null };
  if (kept && kept.text !== withLfEndings(now.text))
    Object.assign(b, { base: kept.base, clean: -1 });
  else unsaved.drop(id);
  openBuffers.set(id, b);
  return b;
}

/** The buffer holds what is on the disk; its undo starts afresh. */
export function reloadFromDisk(id: string, b: Buffer, now: { text: string; hash: string }) {
  b.model.setValue(now.text);
  b.base = now.hash;
  b.clean = b.model.getAlternativeVersionId();
  unsaved.drop(id);
}

/** Its tab is closed: what was typed goes with it. */
export function closeBuffer(id: string) {
  openBuffers.get(id)?.model.dispose();
  openBuffers.delete(id);
  unsaved.drop(id);
}
