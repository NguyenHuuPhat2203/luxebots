// The layout of the panes: kept in `localStorage["layout"]`, and what follows from it.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  chatOnly,
  close as closePane,
  CHANNEL,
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
  parseLayout,
  resize,
  type Side,
  WHOLE,
  type Zone,
} from "./pane_layout";
import { useStored, useStoredText } from "./useStored";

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

/** What differs between the whole interface and a chat channel: the panes, where their layout is kept, whether the tools
 *  start on screen. */
const AS_WHOLE = {
  offered: WHOLE,
  key: "layout",
  tools: "tools",
  first: "on",
  read: (raw: string | null) => parseLayout(raw),
};
const AS_CHANNEL = {
  offered: CHANNEL,
  key: "channel-layout",
  tools: "channel-tools",
  first: "off",
  read: (raw: string | null) => parseLayout(raw, CHANNEL),
};

/** What App holds of the layout: what is drawn, which panes are on screen, and the ways to change it. */
export type PanesApi = {
  /** the panes this page has */
  offered: readonly PaneId[];
  /** what is drawn: the saved layout, or on a narrow screen one group of every open pane */
  view: Layout;
  narrow: boolean;
  /** the panes the human sees now: the shown tab of each group */
  visible: ReadonlySet<PaneId>;
  /** a pane open (shown or behind another tab) */
  isOpen: (id: PaneId) => boolean;
  /** open it if closed, bring its tab forward either way */
  show: (id: PaneId) => void;
  /** whether the tools beside the chat are on screen */
  tools: boolean;
  /** the tools beside the chat put away or brought back (the bar's button, Ctrl+\); the saved layout stays as it is. On a narrow
   *  screen it changes the tab shown: the chat, or the first tool. A focus the change leaves nowhere goes to the chat. */
  toggleTools: () => void;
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

/** The layout, kept in `localStorage["layout"]`, and what follows from it. The narrow screen's shown tab is not saved. A
 *  page that `isChannel` has the panes of one and a layout of its own, and starts with the chat alone. */
export function usePanes(isChannel: boolean): PanesApi {
  const { offered, key, tools: toolsKey, first, read } = isChannel ? AS_CHANNEL : AS_WHOLE;
  const [layout, setLayout] = useStored(key, read, JSON.stringify);
  const [side, setSide] = useStoredText(toolsKey, first); // "off": the tools are put away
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
  const view = useMemo(
    () => (narrow ? flatten(layout, pick) : side === "off" ? chatOnly(layout) : layout),
    [narrow, layout, pick, side],
  );
  const visible = useMemo(() => onScreen(view), [view]);
  const tools = [...visible].some((id) => id !== "chat");
  const show = useCallback(
    (id: PaneId) => {
      setLayout((l) => openPane(l, id));
      setPick(id);
      if (id !== "chat") setSide("on");
    },
    [setLayout, setSide],
  );
  const toggleTools = useCallback(() => {
    // anything of the pane area can hold the focus that the change takes away: a pane's body, its tab, its menu button
    if (tools && document.activeElement?.closest(".panes"))
      focusAfter.current = { id: "chat", lost: true };
    if (tools) narrow ? setPick("chat") : setSide("off");
    else if (narrow || onScreen(layout).size === 1) show(offered[1]);
    else setSide("on");
  }, [tools, narrow, layout, offered, show, setSide]);
  const setOpen = useCallback(
    (id: PaneId, on: boolean) => (on ? show(id) : setLayout((l) => closePane(l, id))),
    [show, setLayout],
  );
  const reset = useCallback(() => {
    setLayout(initial(offered));
    setPick("chat");
    setSide(first);
  }, [offered, first, setLayout, setSide]);
  return useMemo(
    () =>
      panesApi({
        ...{
          offered,
          view,
          narrow,
          visible,
          layout,
          tools,
          show,
          toggleTools,
          setOpen,
          reset,
          edit,
        },
        focusAfter,
      }),
    [offered, view, narrow, visible, layout, tools, show, toggleTools, setOpen, reset, edit],
  );
}

/** `fn` on Ctrl and `key`, from anywhere, the composer too: taken in the capture phase, like Ctrl+O. */
export function useCtrlKey(key: string, fn: () => void) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || e.isComposing) return;
      if (e.key.toLowerCase() !== key) return;
      e.preventDefault();
      fn();
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [key, fn]);
}

/** What `usePanes` hands out: the named edits over `edit`, which sets the layout and may leave a tab to take the focus. */
function panesApi(
  s: Pick<
    PanesApi,
    | "offered"
    | "view"
    | "narrow"
    | "visible"
    | "tools"
    | "show"
    | "toggleTools"
    | "setOpen"
    | "reset"
  > & {
    layout: Layout;
    edit: (fn: (l: Layout) => Layout, focus?: PaneId) => void;
    focusAfter: { current: FocusAfter | null };
  },
): PanesApi {
  const { edit, focusAfter } = s;
  return {
    offered: s.offered,
    view: s.view,
    narrow: s.narrow,
    visible: s.visible,
    isOpen: (id) => isOpen(s.layout, id),
    show: s.show,
    tools: s.tools,
    toggleTools: s.toggleTools,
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
