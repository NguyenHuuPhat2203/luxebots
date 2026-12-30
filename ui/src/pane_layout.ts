// The layout of the panes: pure, no React and no DOM, so node checks it (tests/ui/pane_layout.test.ts). The screen is a tree:
// a group of tabs (the panes that share one place, one of them shown) or a split (kids side by side or one above the
// other, each with its share of the room). Every operation takes a layout and returns a new one that keeps the
// invariants: a pane is in the tree at most once, `chat` is always in it, no group is empty, no split has fewer than two
// kids, the shares of a split sum to 1, and a pane is either in the tree or in `closed`.

/** Where a pane goes when it is opened (or when a saved layout does not know it yet): `main` the conversation, `tools`
 *  the column at the right (a tab beside any pane of the same place that is open). */
export type Home = "main" | "tools";

/** Every pane: its title, its default place and whether the default layout opens it. A new pane is one line here, its icon in
 *  `PaneArea` and one entry in App's pane table. Panes that share a place form one group of tabs in the default layout, in
 *  the order of this table: the first is the tab shown, the others are open behind it (a pane that is not shown is not
 *  built). */
export const PANES = {
  chat: { title: "Chat", home: "main", start: true },
  work: { title: "Team", home: "tools", start: true },
  files: { title: "Files", home: "tools", start: true },
  canvas: { title: "Canvas", home: "tools", start: true },
  git: { title: "Git", home: "tools", start: true },
  changes: { title: "Changes", home: "tools", start: true },
} as const satisfies Record<string, { title: string; home: Home; start: boolean }>;

export type PaneId = keyof typeof PANES;
export const IDS = Object.keys(PANES) as PaneId[];
/** What the whole interface offers: a chat's change is a part of its Git pane. */
export const WHOLE: readonly PaneId[] = IDS.filter((id) => id !== "changes");
/** What a page that is only a chat channel offers: the chat, and the change it asks about. */
export const CHANNEL: readonly PaneId[] = ["chat", "changes"];

export type Group = { kind: "tabs"; ids: PaneId[]; active: PaneId };
export type Split = { kind: "split"; dir: "row" | "col"; kids: Tree[]; sizes: number[] };
export type Tree = Group | Split;
/** `closed`: the panes the human closed (one that is neither in the tree nor here is new, and appears at its place). */
export type Layout = { root: Tree; closed: PaneId[] };

/** A side of a group or of the window. */
export type Side = "left" | "right" | "top" | "bottom";
/** Where a dragged tab lands on a group: the middle joins its tabs, a side splits it. */
export type Zone = Side | "center";

/** The smallest share a kid keeps when a splitter moves. */
export const MIN_SHARE = 0.08;
/** The share a pane pinned to a window edge takes. */
const EDGE_PANE_SHARE = 0.25;
/** The share of the tools beside the chat. */
const TOOLS_SHARE = 0.44;

const homeOf = (id: PaneId): Home => PANES[id].home;
const isPane = (x: unknown): x is PaneId => typeof x === "string" && Object.hasOwn(PANES, x);

export const paneIds = (t: Tree): PaneId[] => (t.kind === "tabs" ? t.ids : t.kids.flatMap(paneIds));
export const isOpen = (l: Layout, id: PaneId) => paneIds(l.root).includes(id);

const solo = (id: PaneId): Group => ({ kind: "tabs", ids: [id], active: id });

/** The tree with its loose ends tied: groups with no pane go, a group's active tab is one of its own, a split of one kid
 *  is that kid, a split inside a split that runs the same way is merged into it (its kids keep their share of the
 *  room), and shares sum to 1. Null when no pane is left. */
function tidy(t: Tree): Tree | null {
  if (t.kind === "tabs") {
    if (t.ids.length === 0) return null;
    return t.ids.includes(t.active) ? t : { ...t, active: t.ids[0] };
  }
  const kids: Tree[] = [];
  const sizes: number[] = [];
  t.kids.forEach((k, i) => {
    const c = tidy(k);
    if (c === null) return;
    if (c.kind === "split" && c.dir === t.dir) {
      c.kids.forEach((g, j) => {
        kids.push(g);
        sizes.push(t.sizes[i] * c.sizes[j]);
      });
    } else {
      kids.push(c);
      sizes.push(t.sizes[i]);
    }
  });
  if (kids.length === 0) return null;
  if (kids.length === 1) return kids[0];
  const sum = sizes.reduce((a, b) => a + b, 0);
  const exact = Math.abs(sum - 1) < 1e-12;
  return { kind: "split", dir: t.dir, kids, sizes: exact ? sizes : sizes.map((s) => s / sum) };
}

/** The tree with `fn` applied to the group that holds `id`. */
function mapGroup(t: Tree, id: PaneId, fn: (g: Group) => Tree): Tree {
  if (t.kind === "tabs") return t.ids.includes(id) ? fn(t) : t;
  return { ...t, kids: t.kids.map((k) => mapGroup(k, id, fn)) };
}

function groupOf(t: Tree, id: PaneId): Group | undefined {
  if (t.kind === "tabs") return t.ids.includes(id) ? t : undefined;
  for (const k of t.kids) {
    const g = groupOf(k, id);
    if (g) return g;
  }
  return undefined;
}

const strip = (t: Tree, id: PaneId) =>
  mapGroup(t, id, (g) => ({ ...g, ids: g.ids.filter((x) => x !== id) }));

/** `fresh` beside `t` on `side`, taking `share` of the room. */
function beside(t: Tree, fresh: Tree, side: Side, share: number): Tree {
  const first = side === "left" || side === "top";
  return {
    kind: "split",
    dir: side === "left" || side === "right" ? "row" : "col",
    kids: first ? [fresh, t] : [t, fresh],
    sizes: first ? [share, 1 - share] : [1 - share, share],
  };
}

/** The default layout of the panes a page `offered`: those whose `start` is set, each in its place: the chat, then the
 *  tools as one group of tabs. `table`: the panes' table (a parameter so a test can try another one). */
export function initial(
  offered: readonly PaneId[] = WHOLE,
  table: Record<PaneId, { home: Home; start: boolean }> = PANES,
): Layout {
  const start = offered.filter((id) => table[id].start);
  const at = (h: Home): Tree => {
    const ids = start.filter((id) => table[id].home === h);
    return { kind: "tabs", ids, active: ids[0] };
  };
  const root = tidy(beside(at("main"), at("tools"), "right", TOOLS_SHARE));
  return { root: root ?? solo("chat"), closed: offered.filter((id) => !table[id].start) };
}

/** The pane's tab brought forward in its group; a pane that is not open is left alone. */
export function activate(l: Layout, id: PaneId): Layout {
  const g = groupOf(l.root, id);
  if (!g || g.active === id) return l;
  return { ...l, root: mapGroup(l.root, id, (x) => ({ ...x, active: id })) };
}

/** `id` onto the group that holds `onto`: its middle joins the tabs, a side splits the group and `id` is the new half.
 *  Nothing happens when either is not open, when they are the same pane, or when `id` is dropped on the middle of its own
 *  group. */
export function move(l: Layout, id: PaneId, onto: PaneId, zone: Zone): Layout {
  const from = groupOf(l.root, id);
  const to = groupOf(l.root, onto);
  if (!from || !to || id === onto) return l;
  if (from === to && zone === "center") return l;
  const rest = tidy(strip(l.root, id));
  if (!rest) return l;
  const root = tidy(
    mapGroup(rest, onto, (g) =>
      zone === "center"
        ? { ...g, ids: [...g.ids, id], active: id }
        : beside(g, solo(id), zone, 0.5),
    ),
  );
  return root ? { ...l, root } : l;
}

/** `id` pinned to a side of the whole window. */
export function moveToEdge(l: Layout, id: PaneId, side: Side): Layout {
  if (!isOpen(l, id)) return l;
  const rest = tidy(strip(l.root, id));
  if (!rest) return l; // the only pane: nothing to be beside
  const root = tidy(beside(rest, solo(id), side, EDGE_PANE_SHARE));
  return root ? { ...l, root } : l;
}

/** `id` closed (it goes to `closed`). Chat cannot be closed; a pane that is not open stays as it is. */
export function close(l: Layout, id: PaneId): Layout {
  if (id === "chat" || !isOpen(l, id)) return l;
  const root = tidy(strip(l.root, id));
  return root ? { root, closed: [...l.closed, id] } : l;
}

/** `ids` with `id` after the last of them that comes before it in the panes' table, at the end when none does. */
const joined = (ids: readonly PaneId[], id: PaneId): PaneId[] => {
  const before = ids.findLastIndex((x) => IDS.indexOf(x) < IDS.indexOf(id));
  return before < 0 ? [...ids, id] : ids.toSpliced(before + 1, 0, id);
};

/** `id` open and, when `front`, in front: an open pane's tab comes forward; a closed one goes to its place, as a tab of the
 *  group of a pane of the same place when one is open (the tab comes forward unless `front` is false), else at the right
 *  edge of the window. */
export function open(l: Layout, id: PaneId, front = true): Layout {
  if (isOpen(l, id)) return activate(l, id);
  const closed = l.closed.filter((c) => c !== id);
  const mate = paneIds(l.root).find((x) => homeOf(x) === homeOf(id));
  const root =
    mate !== undefined
      ? mapGroup(l.root, mate, (g) => ({
          ...g,
          ids: joined(g.ids, id),
          active: front ? id : g.active,
        }))
      : beside(l.root, solo(id), "right", TOOLS_SHARE);
  return { root: tidy(root) ?? l.root, closed };
}

/** `first` as the share of a kid that, with the kid after it, holds `total`: neither goes below the minimum. */
export function clampShare(total: number, first: number): number {
  const min = Math.min(MIN_SHARE, total / 2);
  return Math.min(Math.max(first, min), total - min);
}

/** The split at `path` (kid indices from the root) with kid `at` given the share `first`, the kid after it keeping the
 *  rest of their two shares; neither goes below the minimum. A path that leads to no split changes nothing. */
export function resize(l: Layout, path: number[], at: number, first: number): Layout {
  if (!Number.isFinite(first)) return l;
  const edit = (t: Tree, p: number[]): Tree => {
    if (t.kind === "tabs") return t;
    if (p.length > 0) {
      const [i, ...rest] = p;
      const k = t.kids[i];
      return k === undefined
        ? t
        : { ...t, kids: t.kids.map((x, j) => (j === i ? edit(x, rest) : x)) };
    }
    if (at < 0 || at + 1 >= t.kids.length) return t;
    const total = t.sizes[at] + t.sizes[at + 1];
    const a = clampShare(total, first);
    const sizes = t.sizes.slice();
    sizes[at] = a;
    sizes[at + 1] = total - a;
    return { ...t, sizes };
  };
  const root = edit(l.root, path);
  return root === l.root ? l : { ...l, root };
}

/** The split at `path` with all its kids the same size. */
export function even(l: Layout, path: number[]): Layout {
  const edit = (t: Tree, p: number[]): Tree => {
    if (t.kind === "tabs") return t;
    if (p.length > 0) {
      const [i, ...rest] = p;
      return { ...t, kids: t.kids.map((x, j) => (j === i ? edit(x, rest) : x)) };
    }
    return { ...t, sizes: t.kids.map(() => 1 / t.kids.length) };
  };
  return { ...l, root: edit(l.root, path) };
}

/** Every group of tabs, in screen order. */
export const groups = (t: Tree): Group[] => (t.kind === "tabs" ? [t] : t.kids.flatMap(groups));

/** The panes the human sees: the shown tab of each group. */
export const onScreen = (l: Layout): Set<PaneId> => new Set(groups(l.root).map((g) => g.active));

/** The zone of a group a pointer is over, `x` and `y` being its place in the group from 0 to 1: the outer quarter on the
 *  nearest side splits the group, the middle joins the tabs. */
export function zoneAt(x: number, y: number): Zone {
  const sides: [Side, number][] = [
    ["left", x],
    ["right", 1 - x],
    ["top", y],
    ["bottom", 1 - y],
  ];
  const [side, away] = sides.reduce((a, b) => (b[1] < a[1] ? b : a));
  return away < 0.25 ? side : "center";
}

/** Where a Tab (`dir` 1) or Shift+Tab (-1) goes when it leaves the kept pane (Chat), whose content sits at the end of the
 *  page but is shown at `slot`: the nearest element of `order` (every tabbable element of the page, in document order)
 *  past the slot in that direction that is not the slot and not part of the kept pane (`kept`); undefined when there is none. */
export function beyond<T>(
  order: readonly T[],
  slot: T,
  kept: ReadonlySet<T>,
  dir: 1 | -1,
): T | undefined {
  const at = order.indexOf(slot);
  if (at < 0) return undefined;
  for (let i = at + dir; i >= 0 && i < order.length; i += dir)
    if (!kept.has(order[i])) return order[i];
  return undefined;
}

/** The chat alone, its tools put away: what is saved is not touched. */
export const chatOnly = (l: Layout): Layout => ({ root: solo("chat"), closed: l.closed });

/** A narrow screen: one group with every open pane, `pick` shown (chat when `pick` is not open). The saved layout is not touched. */
export function flatten(l: Layout, pick: PaneId): Layout {
  const ids = paneIds(l.root);
  return {
    root: { kind: "tabs", ids, active: ids.includes(pick) ? pick : "chat" },
    closed: l.closed,
  };
}

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

/** A tree as saved: null when its shape is wrong (a kind, a direction, shares that are not positive numbers summing to 1,
 *  a split of fewer than two kids, a group whose active tab is not its own). A pane that is not `offered` is dropped. */
function readTree(x: unknown, offered: readonly PaneId[]): Tree | null {
  if (!isObj(x)) return null;
  if (x.kind === "tabs") {
    const { ids, active } = x;
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((i) => typeof i === "string"))
      return null;
    if (typeof active !== "string" || !ids.includes(active)) return null;
    const here = ids.filter(isPane).filter((id) => offered.includes(id));
    return { kind: "tabs", ids: here, active: here.find((id) => id === active) ?? here[0] };
  }
  if (x.kind !== "split" || (x.dir !== "row" && x.dir !== "col")) return null;
  const { kids, sizes } = x;
  if (
    !Array.isArray(kids) ||
    kids.length < 2 ||
    !Array.isArray(sizes) ||
    sizes.length !== kids.length
  )
    return null;
  if (!sizes.every((s) => typeof s === "number" && Number.isFinite(s) && s > 0)) return null;
  if (Math.abs(sizes.reduce((a, b) => a + b, 0) - 1) > 1e-6) return null;
  const read1 = kids.map((k) => readTree(k, offered));
  if (read1.some((k) => k === null)) return null;
  return { kind: "split", dir: x.dir, kids: read1 as Tree[], sizes };
}

/** The layout saved as text, of a page that has the panes `offered`: the default when it is missing or broken, else what was saved,
 *  with panes this build no longer has dropped, and every pane it does not know that the human has not closed opened at
 *  its place (as a tab behind the one shown when its place has a group already: a pane the human did not ask for does not
 *  take the screen from the one they were looking at). */
export function parseLayout(raw: string | null, offered: readonly PaneId[] = WHOLE): Layout {
  if (raw === null) return initial(offered);
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return initial(offered);
  }
  if (
    !isObj(data) ||
    !Array.isArray(data.closed) ||
    !data.closed.every((c) => typeof c === "string")
  )
    return initial(offered);
  const tree = readTree(data.root, offered);
  const root = tree && tidy(tree);
  if (!root) return initial(offered);
  const here = paneIds(root);
  if (new Set(here).size !== here.length || !here.includes("chat")) return initial(offered);
  let l: Layout = {
    root,
    closed: [...new Set(data.closed.filter(isPane))].filter(
      (c) => offered.includes(c) && !here.includes(c),
    ),
  };
  for (const id of offered) if (!isOpen(l, id) && !l.closed.includes(id)) l = open(l, id, false);
  return l;
}
