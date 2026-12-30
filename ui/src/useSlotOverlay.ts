import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { watchTabDirection } from "./pane_dom.ts";
import type { Layout } from "./pane_layout.ts";

type SlotWatch = { observer: ResizeObserver; observed: Element | null };
type Placement = { slot: Element | null; layout: Layout };

function layOver(layer: HTMLElement | null, slot: HTMLElement | null): void {
  const area = layer?.parentElement;
  if (!layer || !area) return;
  layer.inert = slot === null;
  layer.style.visibility = slot === null ? "hidden" : "visible";
  if (slot === null) return;
  const areaBox = area.getBoundingClientRect();
  const slotBox = slot.getBoundingClientRect();
  layer.style.left = `${slotBox.left - areaBox.left - area.clientLeft}px`;
  layer.style.top = `${slotBox.top - areaBox.top - area.clientTop}px`;
  layer.style.width = `${slotBox.width}px`;
  layer.style.height = `${slotBox.height}px`;
}

function followSlot(watch: SlotWatch, slot: Element | null): void {
  if (watch.observed === slot) return;
  if (watch.observed) watch.observer.unobserve(watch.observed);
  watch.observed = slot;
  if (watch.observed) watch.observer.observe(watch.observed);
}

export function useSlotOverlay(
  slot: RefObject<HTMLDivElement | null>,
  layout: Layout,
): RefObject<HTMLDivElement | null> {
  const layer = useRef<HTMLDivElement>(null);
  const watch = useRef<SlotWatch | null>(null);
  const placed = useRef<Placement | null>(null);
  const place = (): void => layOver(layer.current, slot.current);
  const latestPlace = useRef(place);
  latestPlace.current = place;
  useLayoutEffect(() => {
    const current = slot.current;
    if (placed.current?.slot !== current || placed.current.layout !== layout) {
      placed.current = { slot: current, layout };
      place();
    }
    const area = layer.current?.parentElement;
    if (!watch.current && area) {
      const observer = new ResizeObserver(() => latestPlace.current());
      observer.observe(area);
      watch.current = { observer, observed: null };
    }
    if (watch.current) followSlot(watch.current, current);
  });
  useEffect(() => {
    const unwatch = watchTabDirection();
    return (): void => {
      unwatch();
      watch.current?.observer.disconnect();
    };
  }, []);
  return layer;
}
