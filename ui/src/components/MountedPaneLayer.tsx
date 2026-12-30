import type {
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  RefObject,
} from "react";
import { MOUNTED_PANE_ELEMENT_ID, tabbableElements, tabDirection } from "../pane_dom.ts";
import { nextOutsidePane, type Layout } from "../pane_layout.ts";
import { useSlotOverlay } from "../useSlotOverlay.ts";

type MountedPaneLayerProps = {
  slot: RefObject<HTMLDivElement | null>;
  layout: Layout;
  children: ReactNode;
};

function leaveOnTab(event: ReactKeyboardEvent<HTMLDivElement>, slot: HTMLElement | null): void {
  if (event.key !== "Tab" || !slot) return;
  const inside = tabbableElements(event.currentTarget);
  if (document.activeElement !== (event.shiftKey ? inside[0] : inside.at(-1))) return;
  const step = event.shiftKey ? -1 : 1;
  const target = nextOutsidePane(tabbableElements(document), slot, new Set(inside), step);
  if (!target) return;
  event.preventDefault();
  target.focus();
}

function passOverOnTab(event: ReactFocusEvent<HTMLDivElement>, slot: HTMLElement | null): void {
  const from = event.relatedTarget;
  const direction = tabDirection();
  if (direction === "none" || from === slot) return;
  if (from instanceof Node && event.currentTarget.contains(from)) return;
  const inside = tabbableElements(event.currentTarget);
  const isBackward = direction === "backward";
  const anchor = isBackward ? inside[0] : inside.at(-1);
  if (!anchor) return;
  const order = tabbableElements(document);
  const mounted = new Set(inside);
  const next = nextOutsidePane(order, anchor, mounted, isBackward ? -1 : 1);
  const wrapped = (): HTMLElement | undefined => order.find((element) => !mounted.has(element));
  (next ?? (isBackward ? undefined : wrapped()))?.focus();
}

export default function MountedPaneLayer({
  slot,
  layout,
  children,
}: MountedPaneLayerProps): ReactNode {
  const layer = useSlotOverlay(slot, layout);
  const focusHandlers = {
    onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>): void => leaveOnTab(event, slot.current),
    onFocus: (event: ReactFocusEvent<HTMLDivElement>): void => passOverOnTab(event, slot.current),
  };
  return (
    <div className="pane-mounted-layer" id={MOUNTED_PANE_ELEMENT_ID} ref={layer} {...focusHandlers}>
      {children}
    </div>
  );
}
