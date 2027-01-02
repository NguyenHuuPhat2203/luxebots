import { useEffect, useRef, useState } from "react";

const COPIED_FEEDBACK_MS = 1500;

function ignoreRefusedClipboard(): void {}

export type CopyFeedback = { isCopied: boolean; copy: (text: string) => void };

export function useCopyFeedback(): CopyFeedback {
  const [isCopied, setIsCopied] = useState(false);
  const timer = useRef(0);
  useEffect((): (() => void) => (): void => clearTimeout(timer.current), []);
  const showCopied = (): void => {
    setIsCopied(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout((): void => setIsCopied(false), COPIED_FEEDBACK_MS);
  };
  const copy = (text: string): void => {
    navigator.clipboard?.writeText(text).then(showCopied).catch(ignoreRefusedClipboard);
  };
  return { isCopied, copy };
}
