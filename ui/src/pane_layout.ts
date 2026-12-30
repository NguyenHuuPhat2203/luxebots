export type Home = "main" | "tools";

export type PaneId = "chat" | "work" | "files" | "canvas" | "git" | "changes";
type PaneFacts = { title: string; home: Home; start: boolean };

export const PANES: Readonly<Record<PaneId, PaneFacts>> = {
  chat: { title: "Chat", home: "main", start: true },
  work: { title: "Team", home: "tools", start: true },
  files: { title: "Files", home: "tools", start: true },
  canvas: { title: "Canvas", home: "tools", start: true },
  git: { title: "Git", home: "tools", start: true },
  changes: { title: "Changes", home: "tools", start: true },
};
export const IDS: PaneId[] = Object.keys(PANES) as PaneId[];
export const WHOLE: readonly PaneId[] = IDS.filter((id) => id !== "changes");
export const CHANNEL: readonly PaneId[] = ["chat", "changes"];

export type Group = { kind: "tabs"; ids: PaneId[]; active: PaneId };
export type Split = { kind: "split"; dir: "row" | "col"; kids: Tree[]; sizes: number[] };
export type Tree = Group | Split;
export type Layout = { root: Tree; closed: PaneId[] };

export type Side = "left" | "right" | "top" | "bottom";
export type Zone = Side | "center";

export const MIN_SHARE: number = 0.08;
const EDGE_PANE_SHARE = 0.25;
const TOOLS_SHARE = 0.44;
const SPLIT_HALF_SHARE = 0.5;
const EDGE_ZONE_SHARE = 0.25;

const homeOf = (id: PaneId): Home => PANES[id].home;
const isPane = (value: unknown): value is PaneId =>
  typeof value === "string" && Object.hasOwn(PANES, value);

export const paneIds = (tree: Tree): PaneId[] =>
  tree.kind === "tabs" ? tree.ids : tree.kids.flatMap(paneIds);
export const isOpen = (layout: Layout, id: PaneId): boolean => paneIds(layout.root).includes(id);

const solo = (id: PaneId): Group => ({ kind: "tabs", ids: [id], active: id });

type Sized = { tree: Tree; size: number };

function flattened(kid: Tree, size: number, direction: Split["dir"]): Sized[] {
  if (kid.kind !== "split" || kid.dir !== direction) return [{ tree: kid, size }];
  return kid.kids.map((tree, index) => ({ tree, size: size * kid.sizes[index] }));
}

function tidy(tree: Tree): Tree | null {
  if (tree.kind === "tabs") {
    if (tree.ids.length === 0) return null;
    return tree.ids.includes(tree.active) ? tree : { ...tree, active: tree.ids[0] };
  }
  const parts = tree.kids.flatMap((kid, index) => {
    const tidied = tidy(kid);
    return tidied === null ? [] : flattened(tidied, tree.sizes[index], tree.dir);
  });
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0].tree;
  const sum = parts.reduce((total, part) => total + part.size, 0);
  const isExact = Math.abs(sum - 1) < 1e-12;
  return {
    kind: "split",
    dir: tree.dir,
    kids: parts.map((part) => part.tree),
    sizes: parts.map((part) => (isExact ? part.size : part.size / sum)),
  };
}

function mapGroup(tree: Tree, id: PaneId, change: (group: Group) => Tree): Tree {
  if (tree.kind === "tabs") return tree.ids.includes(id) ? change(tree) : tree;
  return { ...tree, kids: tree.kids.map((kid) => mapGroup(kid, id, change)) };
}

function groupOf(tree: Tree, id: PaneId): Group | undefined {
  if (tree.kind === "tabs") return tree.ids.includes(id) ? tree : undefined;
  for (const kid of tree.kids) {
    const found = groupOf(kid, id);
    if (found) return found;
  }
  return undefined;
}

const strip = (tree: Tree, id: PaneId): Tree =>
  mapGroup(tree, id, (group) => ({ ...group, ids: group.ids.filter((other) => other !== id) }));

function beside(tree: Tree, added: Tree, side: Side, share: number): Tree {
  const isFirst = side === "left" || side === "top";
  return {
    kind: "split",
    dir: side === "left" || side === "right" ? "row" : "col",
    kids: isFirst ? [added, tree] : [tree, added],
    sizes: isFirst ? [share, 1 - share] : [1 - share, share],
  };
}

export function initial(
  offered: readonly PaneId[] = WHOLE,
  table: Record<PaneId, { home: Home; start: boolean }> = PANES,
): Layout {
  const started = offered.filter((id) => table[id].start);
  const groupAt = (home: Home): Tree => {
    const ids = started.filter((id) => table[id].home === home);
    return { kind: "tabs", ids, active: ids[0] };
  };
  const root = tidy(beside(groupAt("main"), groupAt("tools"), "right", TOOLS_SHARE));
  return { root: root ?? solo("chat"), closed: offered.filter((id) => !table[id].start) };
}

export function activate(layout: Layout, id: PaneId): Layout {
  const group = groupOf(layout.root, id);
  if (!group || group.active === id) return layout;
  return { ...layout, root: mapGroup(layout.root, id, (found) => ({ ...found, active: id })) };
}

export function movePane(layout: Layout, id: PaneId, onto: PaneId, zone: Zone): Layout {
  const source = groupOf(layout.root, id);
  const target = groupOf(layout.root, onto);
  if (!source || !target || id === onto) return layout;
  if (source === target && zone === "center") return layout;
  const rest = tidy(strip(layout.root, id));
  if (!rest) return layout;
  const root = tidy(
    mapGroup(rest, onto, (group) =>
      zone === "center"
        ? { ...group, ids: [...group.ids, id], active: id }
        : beside(group, solo(id), zone, SPLIT_HALF_SHARE),
    ),
  );
  return root ? { ...layout, root } : layout;
}

export function moveToEdge(layout: Layout, id: PaneId, side: Side): Layout {
  if (!isOpen(layout, id)) return layout;
  const rest = tidy(strip(layout.root, id));
  if (!rest) return layout;
  const root = tidy(beside(rest, solo(id), side, EDGE_PANE_SHARE));
  return root ? { ...layout, root } : layout;
}

export function closePane(layout: Layout, id: PaneId): Layout {
  if (id === "chat" || !isOpen(layout, id)) return layout;
  const root = tidy(strip(layout.root, id));
  return root ? { root, closed: [...layout.closed, id] } : layout;
}

const joined = (ids: readonly PaneId[], id: PaneId): PaneId[] => {
  const before = ids.findLastIndex((other) => IDS.indexOf(other) < IDS.indexOf(id));
  return before < 0 ? [...ids, id] : ids.toSpliced(before + 1, 0, id);
};

export function openPane(layout: Layout, id: PaneId, front: boolean = true): Layout {
  if (isOpen(layout, id)) return activate(layout, id);
  const closed = layout.closed.filter((other) => other !== id);
  const mate = paneIds(layout.root).find((other) => homeOf(other) === homeOf(id));
  const root =
    mate !== undefined
      ? mapGroup(layout.root, mate, (group) => ({
          ...group,
          ids: joined(group.ids, id),
          active: front ? id : group.active,
        }))
      : beside(layout.root, solo(id), "right", TOOLS_SHARE);
  return { root: tidy(root) ?? layout.root, closed };
}

export function clampShare(total: number, first: number): number {
  const minimum = Math.min(MIN_SHARE, total / 2);
  return Math.min(Math.max(first, minimum), total - minimum);
}

function editSplit(tree: Tree, path: number[], change: (split: Split) => Tree): Tree {
  if (tree.kind === "tabs") return tree;
  if (path.length === 0) return change(tree);
  const [index, ...rest] = path;
  if (tree.kids[index] === undefined) return tree;
  return {
    ...tree,
    kids: tree.kids.map((kid, other) => (other === index ? editSplit(kid, rest, change) : kid)),
  };
}

export function resize(layout: Layout, path: number[], kidIndex: number, first: number): Layout {
  if (!Number.isFinite(first)) return layout;
  const root = editSplit(layout.root, path, (split) => {
    if (kidIndex < 0 || kidIndex + 1 >= split.kids.length) return split;
    const total = split.sizes[kidIndex] + split.sizes[kidIndex + 1];
    const share = clampShare(total, first);
    const sizes = split.sizes.slice();
    sizes[kidIndex] = share;
    sizes[kidIndex + 1] = total - share;
    return { ...split, sizes };
  });
  return root === layout.root ? layout : { ...layout, root };
}

export function evenSplit(layout: Layout, path: number[]): Layout {
  const root = editSplit(layout.root, path, (split) => ({
    ...split,
    sizes: split.kids.map(() => 1 / split.kids.length),
  }));
  return { ...layout, root };
}

export const groups = (tree: Tree): Group[] =>
  tree.kind === "tabs" ? [tree] : tree.kids.flatMap(groups);

export const onScreen = (layout: Layout): Set<PaneId> =>
  new Set(groups(layout.root).map((group) => group.active));

export function zoneAt(x: number, y: number): Zone {
  const sides: { side: Side; distance: number }[] = [
    { side: "left", distance: x },
    { side: "right", distance: 1 - x },
    { side: "top", distance: y },
    { side: "bottom", distance: 1 - y },
  ];
  const nearest = sides.reduce((best, next) => (next.distance < best.distance ? next : best));
  return nearest.distance < EDGE_ZONE_SHARE ? nearest.side : "center";
}

export function nextOutsidePane<T>(
  order: readonly T[],
  slot: T,
  kept: ReadonlySet<T>,
  direction: 1 | -1,
): T | undefined {
  const start = order.indexOf(slot);
  if (start < 0) return undefined;
  for (let i = start + direction; i >= 0 && i < order.length; i += direction)
    if (!kept.has(order[i])) return order[i];
  return undefined;
}

export const chatOnly = (layout: Layout): Layout => ({ root: solo("chat"), closed: layout.closed });

export function flatten(layout: Layout, pick: PaneId): Layout {
  const ids = paneIds(layout.root);
  return {
    root: { kind: "tabs", ids, active: ids.includes(pick) ? pick : "chat" },
    closed: layout.closed,
  };
}

type SavedObject = Record<string, unknown>;

const isObject = (value: unknown): value is SavedObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

const isShares = (value: unknown, count: number): value is number[] =>
  Array.isArray(value) &&
  value.length === count &&
  value.every((share) => typeof share === "number" && Number.isFinite(share) && share > 0) &&
  Math.abs(value.reduce((total, share) => total + share, 0) - 1) <= 1e-6;

function readGroup(saved: SavedObject, offered: readonly PaneId[]): Tree | null {
  const { ids, active } = saved;
  if (!isStrings(ids) || ids.length === 0) return null;
  if (typeof active !== "string" || !ids.includes(active)) return null;
  const here = ids.filter(isPane).filter((id) => offered.includes(id));
  return { kind: "tabs", ids: here, active: here.find((id) => id === active) ?? here[0] };
}

function readSplit(saved: SavedObject, offered: readonly PaneId[]): Tree | null {
  const { dir, kids, sizes } = saved;
  if (dir !== "row" && dir !== "col") return null;
  if (!Array.isArray(kids) || kids.length < 2 || !isShares(sizes, kids.length)) return null;
  const trees = kids.map((kid) => readTree(kid, offered));
  if (!trees.every((tree) => tree !== null)) return null;
  return { kind: "split", dir, kids: trees, sizes };
}

function readTree(saved: unknown, offered: readonly PaneId[]): Tree | null {
  if (!isObject(saved)) return null;
  if (saved.kind === "tabs") return readGroup(saved, offered);
  return saved.kind === "split" ? readSplit(saved, offered) : null;
}

function savedLayout(raw: string, offered: readonly PaneId[]): Layout | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(data) || !isStrings(data.closed)) return null;
  const tree = readTree(data.root, offered);
  const root = tree && tidy(tree);
  if (!root) return null;
  const here = paneIds(root);
  if (new Set(here).size !== here.length || !here.includes("chat")) return null;
  const closed = [...new Set(data.closed.filter(isPane))].filter(
    (id) => offered.includes(id) && !here.includes(id),
  );
  return { root, closed };
}

export function parseLayout(raw: string | null, offered: readonly PaneId[] = WHOLE): Layout {
  let layout = raw === null ? null : savedLayout(raw, offered);
  if (!layout) return initial(offered);
  for (const id of offered)
    if (!isOpen(layout, id) && !layout.closed.includes(id)) layout = openPane(layout, id, false);
  return layout;
}
