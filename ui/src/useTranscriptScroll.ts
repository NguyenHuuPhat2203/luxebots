import {
  type RefObject,
  type UIEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import type { Entry } from "./blocks.ts";
import type { Item } from "./feed.ts";
import type { TranscriptLine } from "./transcript_rows.ts";

const STICK_THRESHOLD_PX: number = 80;
const FLASH_MS: number = 1600;

export type BottomStick = {
  release: () => void;
  onScroll: (event: UIEvent<HTMLDivElement>) => void;
};

export function useBottomStick(
  log: RefObject<HTMLDivElement | null>,
  items: readonly Item[],
): BottomStick {
  const isStuck = useRef(true);
  const lastScrollTop = useRef(0);
  const lineCount = items.length;
  const last = items[lineCount - 1];
  useLayoutEffect(() => {
    if (lineCount === 0) return;
    if (last && !("rows" in last) && last.type === "human") isStuck.current = true;
    const element = log.current;
    if (element && isStuck.current) element.scrollTop = element.scrollHeight;
  }, [log, lineCount, last]);
  useEffect(() => {
    const element = log.current;
    if (!element) return;
    const followEnd = (): void => {
      if (isStuck.current) element.scrollTop = element.scrollHeight;
    };
    const resizeObserver = new ResizeObserver(followEnd);
    resizeObserver.observe(element);
    element.addEventListener("load", followEnd, true);
    return (): void => {
      resizeObserver.disconnect();
      element.removeEventListener("load", followEnd, true);
    };
  }, [log]);
  const release = useCallback((): void => {
    isStuck.current = false;
  }, []);
  const onScroll = useCallback((event: UIEvent<HTMLDivElement>): void => {
    const element = event.currentTarget;
    const distanceFromEnd = element.scrollHeight - element.scrollTop - element.clientHeight;
    if (distanceFromEnd < STICK_THRESHOLD_PX) isStuck.current = true;
    else if (element.scrollTop < lastScrollTop.current) isStuck.current = false;
    lastScrollTop.current = element.scrollTop;
  }, []);
  return { release, onScroll };
}

type RowTarget = { at: number; keys: string[] };

type JumpOptions = {
  log: RefObject<HTMLDivElement | null>;
  jump: { id: number } | null;
  onJumped: () => void;
  lineCount: number;
  lines: readonly TranscriptLine[];
  rowsById: ReadonlyMap<number, RowTarget>;
  open: (...keys: string[]) => void;
  release: () => void;
};

function isInsideSteps(lines: readonly (TranscriptLine | Entry)[], row: number): boolean {
  return lines.some(
    (line) =>
      "type" in line &&
      line.type === "steps" &&
      line.of.some((step) => (step.type === "reads" ? step.blocks[0] : step).row.id === row),
  );
}

export function useJumpToRow({
  log,
  jump,
  onJumped,
  lineCount,
  lines,
  rowsById,
  open,
  release,
}: JumpOptions): void {
  useEffect(() => {
    if (!jump || lineCount === 0) return;
    const hit = rowsById.get(jump.id);
    const row = hit?.at ?? jump.id;
    const find = (): HTMLElement | undefined =>
      Array.from(log.current?.querySelectorAll<HTMLElement>(`[data-row="${row}"]`) ?? []).at(-1);
    if (!isInsideSteps(lines, row) && !find()) return;
    if (hit) open(...hit.keys);
    release();
    onJumped();
    requestAnimationFrame(() => {
      const element = find();
      element?.scrollIntoView({ block: "center" });
      element?.classList.add("flash");
      setTimeout(() => element?.classList.remove("flash"), FLASH_MS);
    });
  }, [log, jump, lineCount, lines, rowsById, open, release, onJumped]);
}
