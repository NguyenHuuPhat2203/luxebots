import type { ReactNode, RefObject } from "react";
import type { PaneId } from "./pane_layout.ts";
import type { PanesApi } from "./usePanes.ts";

export const ALWAYS_MOUNTED_PANE: PaneId = "chat";
export const MOUNTED_PANE_ELEMENT_ID: string = "pkeep";

export type PaneContext = {
  readonly api: PanesApi;
  readonly body: Record<PaneId, () => ReactNode>;
  readonly waits: PaneId | null;
  readonly draggedPane: PaneId | null;
  readonly setDraggedPane: (pane: PaneId | null) => void;
  readonly slot: RefObject<HTMLDivElement | null>;
};

export const tabElementId = (pane: PaneId): string => `ptab-${pane}`;
export const panelElementId = (pane: PaneId): string => `ppanel-${pane}`;

const TABBABLE_SELECTOR: string =
  'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';

export const tabbableElements = (root: ParentNode): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)).filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(":disabled") &&
      !element.closest("[inert]") &&
      element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility !== "hidden",
  );

export type TabDirection = "none" | "forward" | "backward";

let heldTabDirection: TabDirection = "none";

export const tabDirection = (): TabDirection => heldTabDirection;

function directionOfKey(event: KeyboardEvent): TabDirection {
  if (event.key !== "Tab") return "none";
  return event.shiftKey ? "backward" : "forward";
}

export function watchTabDirection(): () => void {
  const press = (event: KeyboardEvent): void => {
    heldTabDirection = directionOfKey(event);
  };
  const rest = (): void => {
    heldTabDirection = "none";
  };
  window.addEventListener("keydown", press, true);
  window.addEventListener("keyup", rest, true);
  window.addEventListener("pointerdown", rest, true);
  return (): void => {
    window.removeEventListener("keydown", press, true);
    window.removeEventListener("keyup", rest, true);
    window.removeEventListener("pointerdown", rest, true);
  };
}

export function focusIntoMountedPane(): void {
  const layer = document.getElementById(MOUNTED_PANE_ELEMENT_ID);
  const inside: HTMLElement[] = layer ? tabbableElements(layer) : [];
  (tabDirection() === "backward" ? inside.at(-1) : inside[0])?.focus();
}
