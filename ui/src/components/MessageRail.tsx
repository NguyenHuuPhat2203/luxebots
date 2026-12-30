import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

type Message = { id: number; text: string };
type Tick = Message & { topShare: number };

const MIN_MESSAGES = 3;
const SAME_PLACE_SHARE = 0.002;

function ticksOf(scroller: HTMLDivElement, messages: readonly Message[]): Tick[] {
  if (messages.length < MIN_MESSAGES || scroller.scrollHeight <= scroller.clientHeight) return [];
  const rows = new Map(
    Array.from(scroller.querySelectorAll<HTMLElement>(":scope > .human")).map(
      (row: HTMLElement): [string | undefined, HTMLElement] => [row.dataset.row, row],
    ),
  );
  return messages.flatMap((message: Message): Tick[] => {
    const row = rows.get(String(message.id));
    return row ? [{ ...message, topShare: row.offsetTop / scroller.scrollHeight }] : [];
  });
}

const areSameTicks = (previous: readonly Tick[], next: readonly Tick[]): boolean =>
  previous.length === next.length &&
  previous.every(
    (tick: Tick, index: number): boolean =>
      tick.id === next[index].id &&
      Math.abs(tick.topShare - next[index].topShare) < SAME_PLACE_SHARE,
  );

function useTicks(log: RefObject<HTMLDivElement | null>, humans: readonly Message[]): Tick[] {
  const [ticks, setTicks] = useState<Tick[]>([]);
  const messages = useRef(humans);
  messages.current = humans;
  const measuredCount = useRef(-1);
  const measure = useCallback((): void => {
    const next = log.current ? ticksOf(log.current, messages.current) : [];
    setTicks((previous: Tick[]): Tick[] => (areSameTicks(previous, next) ? previous : next));
  }, [log]);
  useLayoutEffect((): void => {
    if (measuredCount.current === humans.length) return;
    measuredCount.current = humans.length;
    measure();
  });
  useEffect((): (() => void) | undefined => {
    const scroller = log.current;
    if (!scroller) return;
    let frame = 0;
    const scheduleMeasure = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const resizeObserver = new ResizeObserver(scheduleMeasure);
    const observeSizes = (): void => {
      resizeObserver.observe(scroller);
      for (const child of Array.from(scroller.children)) resizeObserver.observe(child);
    };
    observeSizes();
    const childObserver = new MutationObserver((): void => {
      observeSizes();
      scheduleMeasure();
    });
    childObserver.observe(scroller, { childList: true });
    return (): void => {
      resizeObserver.disconnect();
      childObserver.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [log, measure]);
  return ticks;
}

type MessageRailProps = {
  log: RefObject<HTMLDivElement | null>;
  humans: Message[];
  onGo: (id: number) => void;
};

export default function MessageRail({ log, humans, onGo }: MessageRailProps): ReactNode {
  const ticks = useTicks(log, humans);
  if (ticks.length === 0) return null;
  return (
    <div className="rail">
      {ticks.map(
        (tick: Tick): ReactNode => (
          <button
            key={tick.id}
            type="button"
            className="rail-tick"
            style={{ top: `${tick.topShare * 100}%` }}
            title={tick.text}
            aria-label={`Go to your message: ${tick.text}`}
            onClick={(): void => onGo(tick.id)}
          />
        ),
      )}
    </div>
  );
}
