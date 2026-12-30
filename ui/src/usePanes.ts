import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  CHANNEL,
  chatOnly,
  closePane,
  evenSplit,
  flatten,
  initial,
  isOpen,
  type Layout,
  movePane,
  moveToEdge,
  onScreen,
  openPane,
  type PaneId,
  parseLayout,
  resize,
  type Side,
  WHOLE,
  type Zone,
} from "./pane_layout";
import { useStored, useStoredText } from "./useStored";

const NARROW_QUERY = "(max-width: 900px)";
let narrowMedia: MediaQueryList | null = null;
const narrowQuery = (): MediaQueryList => {
  narrowMedia ??= matchMedia(NARROW_QUERY);
  return narrowMedia;
};
const watchNarrow = (onChange: () => void): (() => void) => {
  const query = narrowQuery();
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};
const isNarrow = (): boolean => narrowQuery().matches;

export type FocusAfter = { id: PaneId; lost?: boolean };

type PaneKind = {
  offered: readonly PaneId[];
  key: string;
  tools: string;
  first: string;
  read: (raw: string | null) => Layout;
};

const AS_WHOLE: PaneKind = {
  offered: WHOLE,
  key: "layout",
  tools: "tools",
  first: "on",
  read: (raw: string | null): Layout => parseLayout(raw),
};
const AS_CHANNEL: PaneKind = {
  offered: CHANNEL,
  key: "channel-layout",
  tools: "channel-tools",
  first: "off",
  read: (raw: string | null): Layout => parseLayout(raw, CHANNEL),
};

export type PanesApi = {
  offered: readonly PaneId[];
  view: Layout;
  narrow: boolean;
  visible: ReadonlySet<PaneId>;
  isOpen: (id: PaneId) => boolean;
  show: (id: PaneId) => void;
  tools: boolean;
  toggleTools: () => void;
  setOpen: (id: PaneId, shouldOpen: boolean) => void;
  reset: () => void;
  resize: (path: number[], position: number, first: number) => void;
  even: (path: number[]) => void;
  moveTab: (id: PaneId, onto: PaneId, zone: Zone) => void;
  moveToEdge: (id: PaneId, side: Side) => void;
  closeTab: (id: PaneId) => void;
  takeFocus: () => FocusAfter | null;
};

type Kept = {
  layout: Layout;
  setLayout: Dispatch<SetStateAction<Layout>>;
  side: string;
  setSide: Dispatch<SetStateAction<string>>;
  pick: PaneId;
  setPick: (id: PaneId) => void;
  narrow: boolean;
  offered: readonly PaneId[];
  first: string;
};

function useKeptLayout(isChannel: boolean): Kept {
  const { offered, key, tools, first, read } = isChannel ? AS_CHANNEL : AS_WHOLE;
  const [layout, setLayout] = useStored(key, read, JSON.stringify);
  const [side, setSide] = useStoredText(tools, first);
  const [pick, setPick] = useState<PaneId>("chat");
  const narrow = useSyncExternalStore(watchNarrow, isNarrow);
  return { layout, setLayout, side, setSide, pick, setPick, narrow, offered, first };
}

type Shown = Pick<PanesApi, "view" | "visible" | "tools">;

function useShown({ narrow, layout, pick, side }: Kept): Shown {
  const view = useMemo(() => {
    if (narrow) return flatten(layout, pick);
    return side === "off" ? chatOnly(layout) : layout;
  }, [narrow, layout, pick, side]);
  const visible = useMemo(() => onScreen(view), [view]);
  return { view, visible, tools: [...visible].some((id) => id !== "chat") };
}

type Toggles = Pick<PanesApi, "show" | "toggleTools" | "setOpen" | "reset">;

function useToggles(
  kept: Kept,
  tools: boolean,
  focusAfter: { current: FocusAfter | null },
): Toggles {
  const { layout, setLayout, setSide, setPick, narrow, offered, first } = kept;
  const show = useCallback(
    (id: PaneId): void => {
      setLayout((current) => openPane(current, id));
      setPick(id);
      if (id !== "chat") setSide("on");
    },
    [setLayout, setPick, setSide],
  );
  const toggleTools = useCallback((): void => {
    if (tools && document.activeElement?.closest(".panes"))
      focusAfter.current = { id: "chat", lost: true };
    if (tools && narrow) setPick("chat");
    else if (tools) setSide("off");
    else if (narrow || onScreen(layout).size === 1) show(offered[1]);
    else setSide("on");
  }, [tools, narrow, layout, offered, show, setPick, setSide, focusAfter]);
  const setOpen = useCallback(
    (id: PaneId, shouldOpen: boolean): void =>
      shouldOpen ? show(id) : setLayout((current) => closePane(current, id)),
    [show, setLayout],
  );
  const reset = useCallback((): void => {
    setLayout(initial(offered));
    setPick("chat");
    setSide(first);
  }, [offered, first, setLayout, setPick, setSide]);
  return useMemo(
    () => ({ show, toggleTools, setOpen, reset }),
    [show, toggleTools, setOpen, reset],
  );
}

type Edits = Pick<
  PanesApi,
  "resize" | "even" | "moveTab" | "moveToEdge" | "closeTab" | "takeFocus"
>;

function layoutEdits(
  setLayout: Kept["setLayout"],
  focusAfter: { current: FocusAfter | null },
): Edits {
  const edit = (change: (layout: Layout) => Layout, focus?: PaneId): void => {
    if (focus !== undefined) focusAfter.current = { id: focus };
    setLayout(change);
  };
  return {
    resize: (path: number[], position: number, first: number) =>
      edit((layout) => resize(layout, path, position, first)),
    even: (path: number[]) => edit((layout) => evenSplit(layout, path)),
    moveTab: (id: PaneId, onto: PaneId, zone: Zone) =>
      edit((layout) => movePane(layout, id, onto, zone), id),
    moveToEdge: (id: PaneId, side: Side) => edit((layout) => moveToEdge(layout, id, side), id),
    closeTab: (id: PaneId) => edit((layout) => closePane(layout, id), "chat"),
    takeFocus: () => {
      const taken = focusAfter.current;
      focusAfter.current = null;
      return taken;
    },
  };
}

export function usePanes(isChannel: boolean): PanesApi {
  const kept = useKeptLayout(isChannel);
  const { layout, setLayout, narrow, offered } = kept;
  const { view, visible, tools } = useShown(kept);
  const focusAfter = useRef<FocusAfter | null>(null);
  const toggles = useToggles(kept, tools, focusAfter);
  const edits = useMemo(() => layoutEdits(setLayout, focusAfter), [setLayout]);
  return useMemo(
    () => ({
      offered,
      view,
      narrow,
      visible,
      tools,
      isOpen: (id: PaneId): boolean => isOpen(layout, id),
      ...toggles,
      ...edits,
    }),
    [offered, view, narrow, visible, tools, layout, toggles, edits],
  );
}
