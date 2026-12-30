import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { joinDraft, type Pic } from "./composer";

export type Textarea = {
  input: RefObject<HTMLTextAreaElement | null>;
  caret: number;
  setCaret: Dispatch<SetStateAction<number>>;
  placeCaret: (position: number) => void;
};

function useFitOnWidthChange(input: Textarea["input"], fit: () => void): void {
  const latestFit = useRef(fit);
  latestFit.current = fit;
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      latestFit.current();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [input]);
}

export function useTextarea(text: string): Textarea {
  const input = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const pendingCaret = useRef<number | null>(null);
  const renderedText = useRef<string | null>(null);
  const fit = useCallback((): void => {
    const element = input.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, []);
  useFitOnWidthChange(input, fit);
  useLayoutEffect(() => {
    if (renderedText.current === text) return;
    renderedText.current = text;
    fit();
    if (pendingCaret.current !== null) {
      setCaret(pendingCaret.current);
      input.current?.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  }, [text, fit]);
  const placeCaret = useCallback((position: number): void => {
    pendingCaret.current = position;
  }, []);
  return { input, caret, setCaret, placeCaret };
}

export function useRefill(
  refill: { text: string; images: readonly Pic[]; sequence: number } | null,
  textarea: Textarea,
  apply: (next: string, images: readonly Pic[]) => void,
): void {
  const handled = useRef<typeof refill>(null);
  useEffect(() => {
    if (!refill || handled.current === refill) return;
    handled.current = refill;
    const element = textarea.input.current;
    const next = joinDraft(refill.text, element?.value ?? "");
    apply(next, refill.images);
    if (element && element.value === next) {
      element.setSelectionRange(next.length, next.length);
      textarea.setCaret(next.length);
    } else textarea.placeCaret(next.length);
    element?.focus();
  }, [refill, textarea, apply]);
}
