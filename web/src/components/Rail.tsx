import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

type Tick = { id: number; text: string; at: number };

/** A 6px column beside the transcript with a tick for each message the human sent, at the place the message holds in the
 *  whole transcript. Hovering or focusing a tick shows the message's first sentence (`title`); a click goes to it. It shows
 *  with at least three messages and a transcript longer than its frame. `humans` are the messages, `log` the scroller. */
export default function Rail(p: {
  log: RefObject<HTMLDivElement | null>;
  humans: { id: number; text: string }[];
  onGo: (id: number) => void;
}) {
  const [ticks, setTicks] = useState<Tick[]>([]);
  const humans = useRef(p.humans);
  humans.current = p.humans;
  const { log } = p;
  const measure = useCallback(() => {
    const el = log.current;
    const list = humans.current;
    const show = !!el && list.length >= 3 && el.scrollHeight > el.clientHeight;
    const next = show
      ? list.flatMap((h) => {
          const row = el.querySelector<HTMLElement>(`:scope > .human[data-row="${h.id}"]`);
          return row ? [{ ...h, at: row.offsetTop / el.scrollHeight }] : [];
        })
      : [];
    setTicks((prev) =>
      prev.length === next.length &&
      prev.every((t, i) => t.id === next[i].id && Math.abs(t.at - next[i].at) < 0.002)
        ? prev
        : next,
    );
  }, [log]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new human line is the trigger; the observers below cover resizes and groups opening
  useLayoutEffect(measure, [p.humans.length, measure]);
  useEffect(() => {
    const el = log.current;
    if (!el) return;
    let raf = 0;
    const again = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    const size = new ResizeObserver(again); // the panel was resized
    size.observe(el);
    const grew = new MutationObserver(again); // a group opened or closed
    grew.observe(el, { childList: true, subtree: true });
    return () => {
      size.disconnect();
      grew.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [log, measure]);
  if (ticks.length === 0) return null;
  return (
    <div className="rail">
      {ticks.map((t) => (
        <button
          key={t.id}
          type="button"
          className="rail-tick"
          style={{ top: `${t.at * 100}%` }}
          title={t.text}
          aria-label={`Go to your message: ${t.text}`}
          onClick={() => p.onGo(t.id)}
        />
      ))}
    </div>
  );
}
