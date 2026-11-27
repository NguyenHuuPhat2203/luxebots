import {
  Fragment,
  type DragEvent as ReactDragEvent,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Icon from "./Icon";
import {
  beyond,
  clampShare,
  close as closePane,
  even,
  flatten,
  type Group,
  groups,
  initial,
  isOpen,
  type Layout,
  MIN_SHARE,
  move,
  moveToEdge,
  onScreen,
  open as openPane,
  PANES,
  type PaneId,
  paneIds,
  parse,
  resize,
  type Side,
  type Split,
  type Tree,
  type Zone,
  zoneAt,
} from "../panes";
import { useDismiss, useMenuKeys, useTablist } from "../shared";
import "../styles/panes.css";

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
type FocusAfter = { id: PaneId; lost?: boolean };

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
  edit: (fn: (l: Layout) => Layout) => void;
  focusAfter: RefObject<FocusAfter | null>;
};

/** The layout, kept in `localStorage["panes"]`, and what follows from it. The narrow screen's shown tab is not saved. */
export function usePanes(): PanesApi {
  const [layout, setLayout] = useState(() => parse(localStorage.getItem("panes")));
  const [pick, setPick] = useState<PaneId>("chat");
  const narrow = useSyncExternalStore(watchNarrow, isNarrow);
  const focusAfter = useRef<FocusAfter | null>(null);
  useEffect(() => {
    localStorage.setItem("panes", JSON.stringify(layout));
  }, [layout]);
  const view = useMemo(() => (narrow ? flatten(layout, pick) : layout), [narrow, layout, pick]);
  const visible = useMemo(() => onScreen(view), [view]);
  const latest = useRef({ layout, visible, narrow, pick });
  latest.current = { layout, visible, narrow, pick };
  const show = useCallback((id: PaneId) => {
    setLayout((l) => openPane(l, id));
    setPick(id);
  }, []);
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
    [show],
  );
  const setOpen = useCallback(
    (id: PaneId, on: boolean) => (on ? show(id) : setLayout((l) => closePane(l, id))),
    [show],
  );
  const reset = useCallback(() => {
    setLayout(initial());
    setPick("chat");
  }, []);
  // Ctrl+\ opens or closes the Office pane and Ctrl+B the Chats pane, from anywhere, the composer too: taken in the
  // capture phase, like Ctrl+O.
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
  return useMemo(
    () => ({
      view,
      narrow,
      visible,
      isOpen: (id: PaneId) => isOpen(layout, id),
      show,
      toggle,
      setOpen,
      reset,
      edit: setLayout,
      focusAfter,
    }),
    [view, narrow, visible, layout, show, toggle, setOpen, reset],
  );
}

const MIME = "application/x-luxebots-pane";
const tabId = (id: PaneId) => `ptab-${id}`;
const panelId = (id: PaneId) => `ppanel-${id}`;

/** The pane that keeps its state wherever the layout puts it: Chat. Its content is built once, at a fixed place of the
 *  tree, so it is never unmounted: a moved or hidden Chat keeps the composer's text, its images, a typed reason, the
 *  opened blocks and the scroll. The group that shows it has an empty slot, and `Kept` lays the content over that slot;
 *  with no slot it is hidden (and `inert`: no focus, no click). Every other pane is built only while its tab is shown. */
const KEPT: PaneId = "chat";

type Ctx = {
  api: PanesApi;
  body: Record<PaneId, () => ReactNode>;
  /** the pane being dragged */
  drag: PaneId | null;
  setDrag: (id: PaneId | null) => void;
  /** the empty slot of the group that shows the kept pane */
  slot: RefObject<HTMLDivElement | null>;
};

/** The panes, drawn from the layout `api` holds: `body` gives each pane's content (called only for the tab shown, so
 *  a tab that is not shown is not mounted; the kept pane is the exception); `children` are the sheets over the pane area. */
export default function PaneArea(p: {
  api: PanesApi;
  body: Record<PaneId, () => ReactNode>;
  children?: ReactNode;
}) {
  const [drag, setDrag] = useState<PaneId | null>(null);
  const slot = useRef<HTMLDivElement | null>(null);
  const { focusAfter } = p.api;
  useLayoutEffect(() => {
    const f = focusAfter.current;
    if (f === null) return;
    focusAfter.current = null;
    const now = document.activeElement;
    if (f.lost && now && now !== document.body && !now.closest("[inert]")) return; // the focus has a home still
    document.getElementById(tabId(f.id))?.focus();
  });
  const c: Ctx = { api: p.api, body: p.body, drag, setDrag, slot };
  return (
    <div className="panes">
      <TreeView t={p.api.view.root} path={[]} c={c} />
      <Kept slot={slot} view={p.api.view}>
        {p.body[KEPT]()}
      </Kept>
      {p.children}
    </div>
  );
}

/** What the keyboard can reach. */
const TABBABLE =
  'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';
const tabbables = (root: ParentNode) =>
  Array.from(root.querySelectorAll<HTMLElement>(TABBABLE)).filter(
    (e) =>
      e.tabIndex >= 0 &&
      !e.matches(":disabled") &&
      !e.closest("[inert]") &&
      e.getClientRects().length > 0 &&
      getComputedStyle(e).visibility !== "hidden",
  );

/** The Tab key as it is held now: the direction a focus that arrives came from, or none (a click or a script moved it). */
let tabKey: "none" | "fwd" | "back" = "none";

/** Tab (or Shift+Tab) reached the slot: the focus goes on into the kept pane, to its first (last) tabbable element. */
function enterKept() {
  const host = document.getElementById("pkeep");
  const mine = host ? tabbables(host) : [];
  (tabKey === "back" ? mine.at(-1) : mine[0])?.focus();
}

/** The kept pane's content, laid over `slot` (its position and size in the pane area): placed when the slot or the layout
 *  changes, and followed by a `ResizeObserver` when the slot or the area changes size; hidden and inert while there is
 *  no slot. The content comes last in the page but is shown at the slot, so the keyboard follows the screen by hand: Tab
 *  into the slot enters it (`enterKept`), and Tab past its last element (Shift+Tab before its first) goes to the element
 *  beyond the slot (`beyond`). */
function Kept(p: { slot: RefObject<HTMLDivElement | null>; view: Layout; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const watch = useRef<{ ro: ResizeObserver; on: Element | null } | null>(null);
  const placed = useRef<{ slot: Element | null; view: Layout } | null>(null);
  const place = () => {
    const el = host.current;
    const area = el?.parentElement;
    const slot = p.slot.current;
    if (!el || !area) return;
    el.inert = slot === null;
    el.style.visibility = slot === null ? "hidden" : "visible";
    if (slot === null) return; // keeps its last size, so nothing reflows while it is away
    const a = area.getBoundingClientRect();
    const r = slot.getBoundingClientRect();
    el.style.left = `${r.left - a.left - area.clientLeft}px`;
    el.style.top = `${r.top - a.top - area.clientTop}px`;
    el.style.width = `${r.width}px`;
    el.style.height = `${r.height}px`;
  };
  const latest = useRef(place);
  latest.current = place;
  useLayoutEffect(() => {
    const slot = p.slot.current;
    if (placed.current?.slot !== slot || placed.current.view !== p.view) {
      placed.current = { slot, view: p.view };
      place();
    }
    const area = host.current?.parentElement;
    if (!watch.current && area) {
      const ro = new ResizeObserver(() => latest.current());
      ro.observe(area);
      watch.current = { ro, on: null };
    }
    const w = watch.current;
    if (w && w.on !== slot) {
      if (w.on) w.ro.unobserve(w.on);
      w.on = slot;
      if (w.on) w.ro.observe(w.on);
    }
  });
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      tabKey = e.key !== "Tab" ? "none" : e.shiftKey ? "back" : "fwd";
    };
    const rest = () => {
      tabKey = "none";
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", rest, true);
    window.addEventListener("pointerdown", rest, true);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", rest, true);
      window.removeEventListener("pointerdown", rest, true);
      watch.current?.ro.disconnect();
    };
  }, []);
  const leave = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const slot = p.slot.current;
    if (e.key !== "Tab" || !slot) return;
    const mine = tabbables(e.currentTarget);
    if (document.activeElement !== (e.shiftKey ? mine[0] : mine.at(-1))) return;
    const to = beyond(tabbables(document), slot, new Set(mine), e.shiftKey ? -1 : 1);
    if (!to) return;
    e.preventDefault();
    to.focus();
  };
  // A Tab that reaches the content from outside by the page's own order (from the last element of the panes, before it
  // in the page) is not the screen's order: it goes on past the content, wrapping to the first element of the page when
  // nothing follows. The way in is the slot (`enterKept`, whose focus call comes from the slot).
  const arrive = (e: ReactFocusEvent<HTMLDivElement>) => {
    const from = e.relatedTarget;
    if (tabKey === "none" || from === p.slot.current) return;
    if (from instanceof Node && e.currentTarget.contains(from)) return;
    const mine = tabbables(e.currentTarget);
    const back = tabKey === "back";
    const anchor = back ? mine[0] : mine.at(-1);
    if (!anchor) return;
    const order = tabbables(document);
    const kept = new Set(mine);
    (
      beyond(order, anchor, kept, back ? -1 : 1) ??
      (back ? undefined : order.find((x) => !kept.has(x)))
    )?.focus();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only watches the Tab key and the focus of the elements inside it
    <div className="pkeep" id="pkeep" ref={host} onKeyDown={leave} onFocus={arrive}>
      {p.children}
    </div>
  );
}

function TreeView(p: { t: Tree; path: number[]; c: Ctx }) {
  return p.t.kind === "tabs" ? (
    <GroupView g={p.t} c={p.c} />
  ) : (
    <SplitView t={p.t} path={p.path} c={p.c} />
  );
}

function SplitView(p: { t: Split; path: number[]; c: Ctx }) {
  const host = useRef<HTMLDivElement>(null);
  return (
    <div className="psplit" data-dir={p.t.dir} ref={host}>
      {p.t.kids.map((k, i) => (
        <Fragment key={paneIds(k)[0]}>
          {i > 0 && <Splitter t={p.t} path={p.path} at={i - 1} host={host} c={p.c} />}
          <div className="pcell" style={{ flexGrow: p.t.sizes[i] }}>
            <TreeView t={k} path={[...p.path, i]} c={p.c} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

const STEP = 0.02;

/** The line between kid `at` and the next: drag it, or move it with the arrow keys (Shift for bigger steps); a double
 *  click or Enter evens the kids out. A drag sizes the two cells it divides directly and commits the layout once, on
 *  release: the panes (and the transcript in the Chat pane) are not drawn again at every pointer move. */
function Splitter(p: {
  t: Split;
  path: number[];
  at: number;
  host: RefObject<HTMLDivElement | null>;
  c: Ctx;
}) {
  const { t, at } = p;
  const row = t.dir === "row";
  const start = useRef<{
    pos: number;
    first: number;
    total: number;
    room: number;
    now: number;
    cells: [HTMLElement, HTMLElement];
  } | null>(null);
  const [held, setHeld] = useState(false);
  const set = (first: number) => p.c.api.edit((l) => resize(l, p.path, at, first));
  const name = (i: number) => PANES[paneIds(t.kids[i])[0]].title;
  const first = Math.round(t.sizes[at] * 100);
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const less = row ? "ArrowLeft" : "ArrowUp";
    const more = row ? "ArrowRight" : "ArrowDown";
    const step = e.shiftKey ? STEP * 5 : STEP;
    if (e.key === less) set(t.sizes[at] - step);
    else if (e.key === more) set(t.sizes[at] + step);
    else if (e.key === "Enter") p.c.api.edit((l) => even(l, p.path));
    else return;
    e.preventDefault();
  };
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    const host = p.host.current;
    const box = host?.getBoundingClientRect();
    // the host holds cell, line, cell, line, ...: the two cells of this line are 2·at and 2·at + 2
    const a = host?.children[2 * at];
    const b = host?.children[2 * at + 2];
    if (e.button !== 0 || !box || !(a instanceof HTMLElement) || !(b instanceof HTMLElement))
      return;
    e.preventDefault(); // no text selection while dragging
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = {
      pos: row ? e.clientX : e.clientY,
      first: t.sizes[at],
      total: t.sizes[at] + t.sizes[at + 1],
      room: row ? box.width : box.height,
      now: t.sizes[at],
      cells: [a, b],
    };
    setHeld(true);
  };
  const dragTo = (e: ReactPointerEvent) => {
    const s = start.current;
    if (!s) return;
    s.now = clampShare(s.total, s.first + ((row ? e.clientX : e.clientY) - s.pos) / s.room);
    s.cells[0].style.flexGrow = String(s.now);
    s.cells[1].style.flexGrow = String(s.total - s.now);
  };
  const up = () => {
    const s = start.current;
    if (!s) return; // released already (the pointer up, then the lost capture)
    start.current = null;
    setHeld(false);
    if (s.now !== s.first) set(s.now);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a splitter is a focusable separator (the WAI-ARIA pattern); <hr> is not focusable
    <div
      className="psep"
      role="separator"
      tabIndex={0}
      data-held={held || undefined}
      aria-orientation={row ? "vertical" : "horizontal"}
      aria-label={`Resize ${name(at)} and ${name(at + 1)}`}
      aria-valuenow={first}
      aria-valuemin={Math.round(MIN_SHARE * 100)}
      aria-valuemax={100 - Math.round(MIN_SHARE * 100)}
      title="Drag to resize; double click to even out"
      onKeyDown={onKeyDown}
      onPointerDown={down}
      onPointerMove={dragTo}
      onPointerUp={up}
      onPointerCancel={up}
      onLostPointerCapture={up}
      onDoubleClick={() => p.c.api.edit((l) => even(l, p.path))}
    />
  );
}

const SIDE_NAME: Record<Side, string> = { left: "left", right: "right", top: "up", bottom: "down" };

/** Which tab's menu is open and where it opens. */
type TabMenuAt = { id: PaneId; x: number; y: number };

function GroupView(p: { g: Group; c: Ctx }) {
  const { g, c } = p;
  const tabs = useTablist(g.ids, g.active, c.api.show, tabId);
  const [zone, setZone] = useState<Zone | null>(null);
  const [menu, setMenu] = useState<TabMenuAt | null>(null); // the open tab menu: which tab's, and where
  // the pane a drop here moves: not offered on the group that is the dragged pane alone
  const onto =
    c.drag === null || (g.ids.length === 1 && g.ids[0] === c.drag)
      ? null
      : (g.ids.find((x) => x !== c.drag) ?? null);
  const drop = (z: Zone) => {
    const id = c.drag;
    setZone(null);
    c.setDrag(null);
    if (id === null || onto === null) return;
    c.api.focusAfter.current = { id };
    c.api.edit((l) => move(l, id, onto, z));
  };
  const over = (e: ReactDragEvent, z: Zone) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setZone(z);
  };
  const leave = (e: ReactDragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setZone(null);
  };
  const dropOnTabs = (e: ReactDragEvent) => {
    e.preventDefault();
    drop("center");
  };
  return (
    <section className="pgroup" aria-label={`${PANES[g.active].title} group`}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a drop target; the tab menu's Join items are the keyboard way */}
      <div
        className="ptabs"
        onDragOver={onto === null ? undefined : (e) => over(e, "center")}
        onDragLeave={onto === null ? undefined : leave}
        onDrop={onto === null ? undefined : dropOnTabs}
      >
        <div className="ptablist" role="tablist" aria-label="Panes" {...tabs}>
          {g.ids.map((id) => (
            <TabView key={id} id={id} g={g} c={c} onMenu={setMenu} />
          ))}
        </div>
        <TabMenu g={g} c={c} menu={menu} setMenu={setMenu} />
      </div>
      <div
        className="pbody"
        key={g.active}
        role="tabpanel"
        id={panelId(g.active)}
        aria-labelledby={tabId(g.active)}
      >
        {g.active === KEPT ? (
          // biome-ignore lint/a11y/noStaticElementInteractions: the slot only hands the focus on to the kept pane's content
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a stop in the tab order that stands for the kept pane's content
          <div className="pslot" ref={c.slot} tabIndex={0} onFocus={enterKept} aria-owns="pkeep" />
        ) : (
          c.body[g.active]()
        )}
      </div>
      {onto !== null && (
        // biome-ignore lint/a11y/noStaticElementInteractions: a drop target; the tab menu's Move items are the keyboard way
        <div
          className="pdrop"
          onDragOver={(e) => over(e, zoneUnder(e))}
          onDragLeave={leave}
          onDrop={(e) => {
            e.preventDefault();
            drop(zoneUnder(e));
          }}
        >
          {zone !== null && <div className="pzone" data-zone={zone} />}
        </div>
      )}
    </section>
  );
}

/** The zone of the layer a drag is over, from where the pointer is in it. */
const zoneUnder = (e: ReactDragEvent<HTMLElement>) => {
  const r = e.currentTarget.getBoundingClientRect();
  return zoneAt((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
};

/** Where a tab's menu opens: under `el`, kept on screen. */
const menuAt = (id: PaneId, el: HTMLElement): TabMenuAt => {
  const r = el.getBoundingClientRect();
  return { id, x: Math.min(r.left, window.innerWidth - 208), y: r.bottom + 4 };
};

/** One tab: click or Enter shows it, drag moves it, the context menu key (or a right click) opens its menu, which
 *  `TabMenu` draws. */
function TabView(p: { id: PaneId; g: Group; c: Ctx; onMenu: (m: TabMenuAt) => void }) {
  const { id, g, c } = p;
  const { api } = c;
  const active = id === g.active;
  const choose = () => api.show(id);
  return (
    <div className="ptab" role="presentation" data-active={active || undefined}>
      <div
        role="tab"
        id={tabId(id)}
        aria-selected={active}
        aria-controls={active ? panelId(id) : undefined}
        tabIndex={active ? 0 : -1}
        draggable={!api.narrow}
        onClick={choose}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            choose();
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          p.onMenu(menuAt(id, e.currentTarget));
        }}
        onDragStart={(e) => {
          e.dataTransfer.setData(MIME, id);
          e.dataTransfer.effectAllowed = "move";
          setTimeout(() => c.setDrag(id), 0); // the page changes after the drag has begun, or some browsers cancel it
        }}
        onDragEnd={() => c.setDrag(null)}
      >
        {PANES[id].title}
      </div>
    </div>
  );
}

/** The ⋯ button of a group's shown tab, and the menu of the tab `menu` names (it may be another tab, opened by its
 *  context menu key). The button sits beside the tab list, not in it: a tablist owns only tabs. */
function TabMenu(p: {
  g: Group;
  c: Ctx;
  menu: TabMenuAt | null;
  setMenu: (m: TabMenuAt | null) => void;
}) {
  const { g, c, setMenu } = p;
  const { api } = c;
  const { menu } = p;
  const id = menu?.id ?? g.active;
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const shut = useCallback(() => {
    setMenu(null);
    button.current?.focus();
  }, [setMenu]);
  useDismiss(menu !== null, box, shut);
  const keys = useMenuKeys(menu !== null, shut);
  // one group holds every pane on a narrow screen: nowhere to move or join, a pane can only be closed
  if (api.narrow && id === "chat") return null;
  const act =
    (fn: (l: Layout) => Layout, focus: PaneId = id) =>
    () => {
      setMenu(null);
      api.focusAfter.current = { id: focus };
      api.edit(fn);
    };
  const items: { label: string; run: () => void }[] = api.narrow
    ? []
    : [
        ...(["left", "right", "top", "bottom"] as const).map((side) => ({
          label: `Move ${SIDE_NAME[side]}`,
          run: act((l) => moveToEdge(l, id, side)),
        })),
        ...groups(api.view.root)
          .filter((x) => x !== g)
          .map((x) => ({
            label: `Join ${x.ids.map((i) => PANES[i].title).join(" / ")}`,
            run: act((l) => move(l, id, x.active, "center")),
          })),
      ];
  if (id !== "chat") items.push({ label: "Close", run: act((l) => closePane(l, id), "chat") });
  return (
    <div className="ptab-tools" ref={box}>
      <button
        type="button"
        ref={button}
        className="ptab-menu"
        title={`${PANES[g.active].title} pane menu`}
        aria-label={`${PANES[g.active].title} pane menu`}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        onClick={(e) => (menu ? shut() : setMenu(menuAt(g.active, e.currentTarget)))}
      >
        <Icon name="ellipsis" />
      </button>
      {menu && (
        <div
          className="pmenu"
          role="menu"
          aria-label={`${PANES[id].title} pane`}
          style={{ left: menu.x, top: menu.y }}
          {...keys}
        >
          {items.map((i) => (
            <button type="button" role="menuitem" key={i.label} onClick={i.run}>
              {i.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
