import { useEffect } from "react";
import type { Spot } from "./file_tree.ts";
import type { MonacoEditor } from "./useMonacoEditor.ts";

const alreadyRevealed = new WeakSet<Spot>();

export function useRevealLine(
  monaco: MonacoEditor | null,
  isReady: boolean,
  spot: Spot | null,
): void {
  useEffect((): void => {
    if (!monaco || !isReady || !spot?.line || alreadyRevealed.has(spot)) return;
    alreadyRevealed.add(spot);
    const position = { lineNumber: spot.line, column: 1 };
    monaco.editor.revealPositionInCenter(position);
    monaco.editor.setPosition(position);
    monaco.editor.focus();
  }, [monaco, isReady, spot]);
}
