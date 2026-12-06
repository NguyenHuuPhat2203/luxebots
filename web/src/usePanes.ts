// The layout of the panes: kept in `localStorage["panes"]`, and what follows from it.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  close as closePane,
  even,
  flatten,
  initial,
  isOpen,
  type Layout,
  move,
  moveToEdge,
  onScreen,
  open as openPane,
  type PaneId,
  parse,
  resize,
  type Side,
  type Zone,
} from "./panes";
import { useStored } from "./useStored";

/** Under this width the panes are one group of tabs. */
const NARROW = "(max-width: 900px)";
const watchNarrow = (fn: () => void) => {
  const m = matchMedia(NARROW);
  m.addEventListener("change", fn);
  return () => m.removeEventListener("change", fn);
};
const isNarrow = () => matchMedia(NARROW).matches;

/** The tab that takes the focus once the layout has changed (a keyboard move leaves it behind). With `lost` it does only
 *  if the change left the focus nowhere (on the page, or in a pane that is now hidden). */
export type FocusAfter = { id: PaneId; lost?: boolean };

/** What App holds of the layout: what is drawn, which panes are on screen, and the ways to change it. */
export type PanesApi = {
  /** what is drawn: the saved layout, or on a narrow screen one group of every open pane */
  view: Layout;
  narrow: boolean;
  /** the panes the human sees now: the shown tab of each group */
  visible: ReadonlySet<PaneId>;
  /** a pane open (shown or behind another tab) */
  isOpen: (id: PaneId) => boolean;
  /** open it if closed, bring its tab forward either way */
  show: (id: PaneId) => void;
  /** a key's toggle (Ctrl+B, Ctrl+\): a pane on screen closes, one behind a tab or closed comes to the front. On a narrow
   *  screen an open pane only changes the tab shown (back to chat when it is the one shown) and leaves the saved layout
   *  alone; a closed one is opened in the saved layout and brought to the front. A focus the change leaves nowhere goes
   *  to a tab (`focusAfter`). */
  toggle: (id: PaneId) => void;
  /** the menu's toggle: an open pane closes, a closed one opens */
  setOpen: (id: PaneId, on: boolean) => void;
  reset: () => void;
  /** the splitter between kids `at` and `at + 1` of the split at `path` puts `first` (a share) in the first */
  resize: (path: number[], at: number, first: number) => void;
  /** the split at `path` takes equal shares */
  even: (path: number[]) => void;
  /** `id` goes next to `onto` (`zone`: beside it, or `center` into its group); its tab takes the focus */
  moveTab: (id: PaneId, onto: PaneId, zone: Zone) => void;
  /** `id` goes to an edge of the area; its tab takes the focus */
  moveToEdge: (id: PaneId, side: Side) => void;
  /** a pane closes; the Chat tab takes the focus */
  closeTab: (id: PaneId) => void;
  /** the tab that is to take the focus now, once; null when none is */
  takeFocus: () => FocusAfter | null;
};

/** The layout, kept in `localStorage["panes"]`, and what follows from it. The narrow screen's shown tab is not saved. */
export function usePanes(): PanesApi {
  const [layout, setLayout] = useStored("panes", parse, JSON.stringify);
  const [pick, setPick] = useState<PaneId>("chat");
  const narrow = useSyncExternalStore(watchNarrow, isNarrow);
  const focusAfter = useRef<FocusAfter | null>(null);
  const edit = useCallback(
    (fn: (l: Layout) => Layout, focus: PaneId | null = null) => {
      if (focus !== null) focusAfter.current = { id: focus };
      setLayout(fn);
    },
    [setLayout],
  );
  const view = useMemo(() => (narrow ? flatten(layout, pick) : layout), [narrow, layout, pick]);
  const visible = useMemo(() => onScreen(view), [view]);
  const latest = useRef({ layout, visible, narrow, pick });
  latest.current = { layout, visible, narrow, pick };
  const show = useCallback(
    (id: PaneId) => {
      setLayout((l) => openPane(l, id));
      setPick(id);
    },
    [setLayout],
  );
  const toggle = useCallback(
    (id: PaneId) => {
      const now = latest.current;
      let to = id; // the tab that takes the focus if the change leaves it nowhere
      if (now.narrow && isOpen(now.layout, id)) {
        to = now.pick === id ? "chat" : id;
        setPick((p) => (p === id ? "chat" : id));
      } else if (!now.narrow && id !== "chat" && now.visible.has(id)) {
        to = "chat";
        setLayout((l) => closePane(l, id));
      } else show(id);
      // anything of the pane area can hold the focus that the change takes away: a pane's body, its tab, its menu
      // button, a splitter beside it
      if (document.activeElement?.closest(".panes")) focusAfter.current = { id: to, lost: true };
    },
    [show, setLayout],
  );
  const setOpen = useCallback(
    (id: PaneId, on: boolean) => (on ? show(id) : setLayout((l) => closePane(l, id))),
    [show, setLayout],
  );
  const reset = useCallback(() => {
    setLayout(initial());
    setPick("chat");
  }, [setLayout]);
  useFlipKeys(toggle);
  return useMemo(
    () => apiOf({ view, narrow, visible, layout, show, toggle, setOpen, reset, edit, focusAfter }),
    [view, narrow, visible, layout, show, toggle, setOpen, reset, edit],
  );
}

/** Ctrl+\ opens or closes the Office pane and Ctrl+B the Chats pane, from anywhere, the composer too: taken in the
 *  capture phase, like Ctrl+O. */
function useFlipKeys(toggle: (id: PaneId) => void) {
  useEffect(() => {
    const flip = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || e.isComposing) return;
      const pane = e.key === "\\" ? "office" : e.key.toLowerCase() === "b" ? "chats" : null;
      if (pane === null) return;
      e.preventDefault();
      toggle(pane);
    };
    window.addEventListener("keydown", flip, true);
    return () => window.removeEventListener("keydown", flip, true);
  }, [toggle]);
}

/** What `usePanes` hands out: the named edits over `edit`, which sets the layout and may leave a tab to take the focus. */
function apiOf(
  s: Pick<PanesApi, "view" | "narrow" | "visible" | "show" | "toggle" | "setOpen" | "reset"> & {
    layout: Layout;
    edit: (fn: (l: Layout) => Layout, focus?: PaneId) => void;
    focusAfter: { current: FocusAfter | null };
  },
): PanesApi {
  const { edit, focusAfter } = s;
  return {
    view: s.view,
    narrow: s.narrow,
    visible: s.visible,
    isOpen: (id) => isOpen(s.layout, id),
    show: s.show,
    toggle: s.toggle,
    setOpen: s.setOpen,
    reset: s.reset,
    resize: (path, at, first) => edit((l) => resize(l, path, at, first)),
    even: (path) => edit((l) => even(l, path)),
    moveTab: (id, onto, zone) => edit((l) => move(l, id, onto, zone), id),
    moveToEdge: (id, side) => edit((l) => moveToEdge(l, id, side), id),
    closeTab: (id) => edit((l) => closePane(l, id), "chat"),
    takeFocus: () => {
      const f = focusAfter.current;
      focusAfter.current = null;
      return f;
    },
  };
}
