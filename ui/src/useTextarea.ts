import { joinDraft, type Pic } from "./composer";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** The composer's textarea: it grows with `text` up to the CSS max-height, then scrolls; it is fitted again when the box
 *  changes width (the Chat pane moves, or is first laid out), as the text wraps differently. `caret` follows the
 *  selection; `placeCaret(n)` sets it once `text` has rendered (a pick or a refill asked). */
export function useTextarea(text: string) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const place = useRef<number | null>(null);
  const fit = () => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  const fitNow = useRef(fit);
  fitNow.current = fit;
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    let width = el.clientWidth;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return; // its own height change is not a reason to fit again
      width = el.clientWidth;
      fitNow.current();
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `text` is what changes the height
  useLayoutEffect(() => {
    fit();
    if (place.current !== null) {
      setCaret(place.current);
      input.current?.setSelectionRange(place.current, place.current);
      place.current = null;
    }
  }, [text]);
  const placeCaret = useCallback((n: number) => {
    place.current = n;
  }, []);
  return {
    input,
    caret,
    setCaret,
    placeCaret,
  };
}

/** Messages put back into the field (`refill`, a new `n` each time): the text goes before what is typed (`joinDraft`), their
 *  images are handed on with it (`apply`), and the field takes the focus with the caret at the end. */
export function useRefill(
  refill: { text: string; images: readonly Pic[]; n: number } | null,
  ta: ReturnType<typeof useTextarea>,
  apply: (next: string, images: readonly Pic[]) => void,
) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a new refill comes, whatever else changed
  useEffect(() => {
    if (!refill) return;
    const el = ta.input.current;
    const next = joinDraft(refill.text, el?.value ?? "");
    apply(next, refill.images);
    if (el && el.value === next) {
      // Same text: no render follows, so the caret moves here.
      el.setSelectionRange(next.length, next.length);
      ta.setCaret(next.length);
    } else ta.placeCaret(next.length);
    el?.focus();
  }, [refill]);
}
