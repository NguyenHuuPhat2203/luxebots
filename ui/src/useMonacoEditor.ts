import { type RefObject, useEffect, useState } from "react";
import { bufferOf, type Editor, editorKit, type MonacoModule } from "./editor_buffers.ts";

const EDITOR_FONT_PX = 14;
const EDITOR_PADDING_PX = 8;

export type MonacoEditor = { kit: MonacoModule; editor: Editor };

type MonacoEditorArguments = {
  id: string;
  file: string;
  host: RefObject<HTMLDivElement | null>;
  onFailure: (refusal: string) => void;
};

function createEditor(kit: MonacoModule, host: HTMLDivElement, file: string): Editor {
  return kit.editor.create(host, {
    model: null,
    ariaLabel: file,
    automaticLayout: true,
    fixedOverflowWidgets: true,
    fontFamily: getComputedStyle(host).fontFamily,
    fontSize: EDITOR_FONT_PX,
    glyphMargin: true,
    padding: { top: EDITOR_PADDING_PX, bottom: EDITOR_PADDING_PX },
    smoothScrolling: true,
    theme: "luxebots",
    unusualLineTerminators: "off",
  });
}

export function useMonacoEditor({
  id,
  file,
  host,
  onFailure,
}: MonacoEditorArguments): MonacoEditor | null {
  const [monaco, setMonaco] = useState<MonacoEditor | null>(null);
  useEffect((): (() => void) => {
    let editor: Editor | null = null;
    let left = false;
    editorKit().then(
      (kit: MonacoModule): void => {
        if (left || !host.current) return;
        editor = createEditor(kit, host.current, file);
        setMonaco({ kit, editor });
      },
      (): void => onFailure("The editor did not load. Reload the page."),
    );
    return (): void => {
      left = true;
      const buffer = bufferOf(id);
      if (editor && buffer) buffer.view = editor.saveViewState();
      editor?.dispose();
    };
  }, [id, file, host, onFailure]);
  return monaco;
}
