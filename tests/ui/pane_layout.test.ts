import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activate,
  CHANNEL,
  chatOnly,
  clampShare,
  closePane,
  evenSplit,
  flatten,
  type Group,
  groups,
  initial,
  type Layout,
  MIN_SHARE,
  movePane,
  moveToEdge,
  nextOutsidePane,
  onScreen,
  openPane,
  PANES,
  type PaneId,
  paneIds,
  parseLayout,
  resize,
  type Tree,
  WHOLE,
  zoneAt,
} from "../../ui/src/pane_layout.ts";

function showGroup(group: Group): string {
  if (group.ids.length === 1) return group.ids[0];
  return `{${group.ids.map((id) => (id === group.active ? `${id}*` : id)).join(",")}}`;
}

const show = (tree: Tree): string =>
  tree.kind === "tabs" ? showGroup(tree) : `${tree.dir}(${tree.kids.map(show).join(",")})`;

const tabs = (ids: PaneId[], active = ids[0]): Tree => ({ kind: "tabs", ids, active });
const row = (...kids: Tree[]): Tree => ({
  kind: "split",
  dir: "row",
  kids,
  sizes: kids.map(() => 1 / kids.length),
});
const col = (...kids: Tree[]): Tree => ({
  kind: "split",
  dir: "col",
  kids,
  sizes: kids.map(() => 1 / kids.length),
});
const lay = (root: Tree, closed: PaneId[] = []): Layout => ({
  root,
  closed: [...closed, ...WHOLE.filter((id) => !paneIds(root).includes(id) && !closed.includes(id))],
});

function sound(layout: Layout): Layout {
  const ids = paneIds(layout.root);
  assert.equal(new Set(ids).size, ids.length, `a pane is there twice: ${show(layout.root)}`);
  assert.ok(ids.includes("chat"), "chat is always open");
  assert.ok(!layout.closed.includes("chat"), "chat is never closed");
  for (const closedId of layout.closed)
    assert.ok(!ids.includes(closedId), `${closedId} is both open and closed`);
  assert.equal(new Set(layout.closed).size, layout.closed.length);
  assert.deepEqual([...ids, ...layout.closed].sort(), [...WHOLE].sort());
  const walk = (tree: Tree): void => {
    if (tree.kind === "tabs") {
      assert.ok(tree.ids.length > 0, "an empty group");
      assert.ok(tree.ids.includes(tree.active), "the active tab is in its group");
      return;
    }
    assert.ok(tree.kids.length >= 2, "a split with fewer than two kids");
    assert.equal(tree.sizes.length, tree.kids.length);
    assert.ok(Math.abs(tree.sizes.reduce((a, b) => a + b, 0) - 1) < 1e-9, "sizes sum to 1");
    for (const share of tree.sizes) assert.ok(share > 0);
    for (const kid of tree.kids) {
      if (kid.kind === "split")
        assert.notEqual(kid.dir, tree.dir, "a split inside a split of its direction");
      walk(kid);
    }
  };
  walk(layout.root);
  return layout;
}

const four = (): Layout =>
  lay(row(tabs(["files"]), tabs(["chat"]), col(tabs(["work"]), tabs(["git"]))));
const tabsOnly = (): Layout => lay(tabs(["chat"]), ["files", "work", "git"]);
const three = (): Layout => lay(row(tabs(["files"]), tabs(["chat"]), tabs(["work"])));
const quiet = (): Layout => (["files", "canvas", "git"] as const).reduce(closePane, initial());

test("test_the_default_layout_the_pane_table_the_tabs_on_screen_the_drop_zones_and_the_group_order_are_what_the_screen_shows", () => {
  {
    const layout = sound(initial());
    assert.equal(
      show(layout.root),
      "row(chat,{work*,files,canvas,git})",
      "The chat with the team alone beside it.; the default layout is the chat with its tools in one group beside it",
    );
    assert.deepEqual(layout.closed, []);
    assert.ok(
      layout.root.kind === "split" && layout.root.sizes[0] > layout.root.sizes[1],
      "the chat is the wide one",
    );
    assert.deepEqual(
      [...onScreen(layout)].sort(),
      ["chat", "work"],
      "the team is the tab shown: the Office is open behind it, so its scene is not built",
    );
    assert.equal(
      show(chatOnly(layout).root),
      "chat",
      "the tools put away: only the chat is drawn, and what is saved is the same",
    );
  }
  {
    const layout = lay(row(tabs(["files", "work"], "work"), tabs(["chat", "git"], "chat")));
    assert.deepEqual(
      [...onScreen(layout)].sort(),
      ["chat", "work"],
      "only the active tab of each group is on screen",
    );
  }
  for (const id of Object.keys(PANES) as PaneId[]) {
    assert.ok(PANES[id].title.length > 0);
    assert.ok(["main", "tools"].includes(PANES[id].home));
  }
  assert.equal(PANES.chat.start, true);
  assert.equal(zoneAt(0.5, 0.5), "center");
  assert.equal(zoneAt(0.1, 0.5), "left");
  assert.equal(zoneAt(0.9, 0.5), "right");
  assert.equal(zoneAt(0.5, 0.1), "top");
  assert.equal(zoneAt(0.5, 0.9), "bottom");
  assert.equal(zoneAt(0.25, 0.5), "center", "the quarter is the zone's width, not its edge");
  assert.equal(zoneAt(0.2, 0.1), "top", "a corner goes to the nearer side");
  assert.equal(zoneAt(0.1, 0.2), "left");
  assert.equal(zoneAt(-0.5, 0.5), "left", "a pointer just outside still lands");
  assert.equal(zoneAt(1.5, 0.5), "right");
  {
    const layout = lay(row(tabs(["files"]), tabs(["chat", "work"]), col(tabs(["git"]))));
    assert.deepEqual(
      groups(layout.root).map((g) => g.ids),
      [["files"], ["chat", "work"], ["git"]],
      "the groups are listed in screen order",
    );
  }
  assert.equal(
    zoneAt(0.25, 0.25),
    "center",
    "edges: the drop zones at the exact quarter lines and at the corners",
  );
  assert.equal(zoneAt(0.2499, 0.5), "left");
  assert.equal(zoneAt(0.7501, 0.5), "right");
  assert.equal(zoneAt(0, 0), "left", "a corner tie goes to the first side");
  assert.equal(zoneAt(1, 1), "right");
  assert.equal(zoneAt(0.5, 1.5), "bottom");
});

test("test_moving_a_pane_joins_a_group_splits_one_or_pins_it_to_the_window_edge", () => {
  {
    const layout = sound(movePane(four(), "git", "work", "center"));
    assert.equal(
      show(layout.root),
      "row(files,chat,{work,git*})",
      "dropping on the middle of a group joins its tabs",
    );
    const sole = sound(movePane(four(), "files", "chat", "center"));
    assert.equal(
      show(sole.root),
      "row({chat,files*},col(work,git))",
      "the emptied group is gone, not left blank",
    );
  }
  {
    const side = (zone: "left" | "right" | "top" | "bottom"): string =>
      show(sound(movePane(four(), "git", "chat", zone)).root);
    assert.equal(
      side("left"),
      "row(files,git,chat,work)",
      "dropping on an edge splits the group that side and the pane is the new half",
    );
    assert.equal(side("right"), "row(files,chat,git,work)");
    assert.equal(side("top"), "row(files,col(git,chat),work)");
    assert.equal(side("bottom"), "row(files,col(chat,git),work)");
  }
  {
    const layout = sound(movePane(four(), "files", "work", "bottom"));
    assert.equal(
      show(layout.root),
      "row(chat,col(work,files,git))",
      "a split next to one that runs the same way joins it and splits its share; not col(col(work,files),git)",
    );
    const inner = layout.root.kind === "split" ? layout.root.kids[1] : null;
    assert.ok(inner?.kind === "split");
    if (inner?.kind !== "split") return;
    assert.deepEqual(inner.sizes, [0.25, 0.25, 0.5], "work and changes share what work had");
  }
  {
    const joined = lay(row(tabs(["files"]), tabs(["chat", "work"], "work")), ["git"]);
    const out = sound(movePane(joined, "work", "chat", "right"));
    assert.equal(
      show(out.root),
      "row(files,chat,work)",
      "a tab can leave its own group and dropping it on itself changes nothing",
    );
    assert.equal(movePane(joined, "work", "chat", "center"), joined, "its own group's middle");
    assert.equal(movePane(joined, "work", "work", "left"), joined);
    const alone = four();
    assert.equal(movePane(alone, "files", "files", "right"), alone);
  }
  {
    const layout = quiet();
    assert.equal(
      movePane(layout, "git", "chat", "left"),
      layout,
      "a pane that is not open cannot be moved",
    );
    assert.equal(movePane(layout, "work", "git", "left"), layout);
  }
  {
    const edge = (side: "left" | "right" | "top" | "bottom"): string =>
      show(sound(moveToEdge(four(), "work", side)).root);
    assert.equal(
      edge("left"),
      "row(work,files,chat,git)",
      "moving to an edge of the window pins the pane there",
    );
    assert.equal(edge("right"), "row(files,chat,git,work)");
    assert.equal(edge("top"), "col(work,row(files,chat,git))");
    assert.equal(edge("bottom"), "col(row(files,chat,git),work)");
    const layout = quiet();
    assert.equal(
      moveToEdge(lay(tabs(["chat"]), ["files", "work", "git"]), "chat", "left").root.kind,
      "tabs",
      "nothing else to pin beside",
    );
    assert.equal(show(sound(moveToEdge(layout, "chat", "left")).root), "row(chat,work)");
  }
  const untouched = quiet();
  assert.equal(
    moveToEdge(untouched, "git", "left"),
    untouched,
    "edges: a pane that is not open as the target, one pane left alone, a tab moved onto a group of its own kind",
  );
  const lone = tabsOnly();
  assert.equal(movePane(lone, "chat", "chat", "left"), lone);
  assert.equal(moveToEdge(lone, "chat", "top"), lone);
  const joined = sound(movePane(four(), "work", "git", "center"));
  assert.equal(show(joined.root), "row(files,chat,{git,work*})");
  assert.equal(
    show(sound(movePane(joined, "work", "files", "top")).root),
    "row(col(work,files),chat,git)",
  );
});

test("test_closing_a_pane_keeps_chat_gives_the_share_to_the_others_and_activates_another_tab", () => {
  {
    const layout = sound(closePane(four(), "git"));
    assert.equal(
      show(layout.root),
      "row(files,chat,work)",
      "closing a pane puts it in the closed list and chat cannot be closed; the split of one is gone",
    );
    assert.deepEqual(layout.closed, ["canvas", "git"]);
    const original = four();
    assert.equal(closePane(original, "chat"), original);
    const shut = sound(closePane(closePane(original, "work"), "git"));
    assert.deepEqual(shut.closed.sort(), ["canvas", "git", "work"]);
    assert.equal(closePane(shut, "git"), shut, "already closed");
  }
  {
    const layout = lay(row(tabs(["chat", "work", "git"], "work"), tabs(["files"])));
    const out = sound(closePane(layout, "work"));
    assert.equal(
      show(out.root),
      "row({chat*,git},files)",
      "closing the active tab activates another of its group",
    );
    assert.deepEqual(out.closed, ["canvas", "work"]);
  }
  {
    const layout = lay(col(tabs(["files"]), tabs(["work"]), tabs(["git"])), []);
    const withChat = lay(row(tabs(["chat"]), layout.root));
    const out = sound(closePane(withChat, "work"));
    const split = out.root;
    assert.ok(
      split.kind === "split",
      "closing the last pane of a column gives its share to the others",
    );
    if (split.kind !== "split") return;
    const inner = split.kids[1];
    assert.ok(inner.kind === "split" && inner.sizes.length === 2);
    if (inner.kind === "split") assert.ok(Math.abs(inner.sizes[0] - 0.5) < 1e-9);
  }
  let all = four();
  for (const id of ["files", "work", "git"] as const) all = sound(closePane(all, id));
  assert.equal(
    show(all.root),
    "chat",
    "edges: closing and reopening every pane but chat leaves only chat; a closed list keeps the order it was closed in",
  );
  assert.deepEqual(all.closed, ["canvas", "files", "work", "git"]);
  assert.equal(closePane(all, "chat"), all);
});

test("test_opening_a_pane_puts_it_where_its_kind_lives_in_front_or_behind_the_shown_tab", () => {
  {
    assert.equal(
      show(sound(openPane(quiet(), "git")).root),
      "row(chat,{work,git*})",
      "a tool opens as a tab beside another one, in front",
    );
    assert.deepEqual(sound(openPane(quiet(), "git")).closed, ["files", "canvas"]);
    const none = sound(closePane(quiet(), "work"));
    assert.equal(
      show(sound(openPane(none, "git")).root),
      "row(chat,git)",
      "with none open it takes the right edge",
    );
  }
  {
    const layout = lay(tabs(["chat", "git"], "git"));
    assert.equal(
      show(openPane(layout, "files", false).root),
      "{chat,files,git*}",
      "a pane that joins a group without being asked for stays behind the shown tab",
    );
    assert.equal(show(openPane(layout, "files").root), "{chat,files*,git}");
  }
  {
    const layout = lay(row(tabs(["files"]), tabs(["chat", "work"], "chat")), ["git"]);
    const out = sound(openPane(layout, "work"));
    assert.equal(
      show(out.root),
      "row(files,{chat,work*})",
      "opening an open pane brings its tab forward",
    );
    assert.equal(show(sound(activate(layout, "work")).root), "row(files,{chat,work*})");
    assert.equal(activate(layout, "git"), layout, "a closed pane has no tab to bring forward");
  }
});

test("test_resizing_keeps_the_total_and_the_minimum_share_and_reaches_a_nested_split", () => {
  {
    const layout = three();
    const out = sound(resize(layout, [], 0, 0.3));
    assert.ok(
      out.root.kind === "split",
      "resizing moves the boundary between two kids and keeps the total",
    );
    if (out.root.kind !== "split" || layout.root.kind !== "split") return;
    const [first, second, third] = out.root.sizes;
    assert.ok(Math.abs(first - 0.3) < 1e-9);
    assert.ok(Math.abs(first + second - (layout.root.sizes[0] + layout.root.sizes[1])) < 1e-9);
    assert.equal(third, layout.root.sizes[2], "the kid after the pair is untouched");
  }
  {
    const small = resize(three(), [], 1, 0);
    assert.ok(
      small.root.kind === "split" && small.root.sizes[1] > 0.05,
      "a kid never shrinks below its minimum share",
    );
    const big = sound(resize(three(), [], 1, 5));
    assert.ok(big.root.kind === "split" && big.root.sizes[2] > 0.05);
  }
  {
    assert.equal(
      clampShare(0.6, 0.3),
      0.3,
      "a drag clamps its share the way a resize does; the splitter sizes the cells by hand while it is dragged, and `resize` commits the same share at the release",
    );
    assert.equal(clampShare(0.6, -1), MIN_SHARE);
    assert.equal(clampShare(0.6, 5), 0.6 - MIN_SHARE);
    assert.equal(
      clampShare(0.1, 0.09),
      0.05,
      "two kids that cannot both have the minimum share it between them",
    );
    const layout = three();
    if (layout.root.kind !== "split") return assert.fail("three panes are a split");
    const total = layout.root.sizes[0] + layout.root.sizes[1];
    for (const first of [-1, 0.05, 0.3, 5]) {
      const out = resize(layout, [], 0, first);
      assert.ok(out.root.kind === "split" && out.root.sizes[0] === clampShare(total, first));
    }
  }
  {
    const layout = sound(resize(four(), [2], 0, 0.7));
    assert.ok(layout.root.kind === "split", "resizing reaches a split inside a split by its path");
    if (layout.root.kind !== "split") return;
    const inner = layout.root.kids[2];
    assert.ok(inner.kind === "split" && Math.abs(inner.sizes[0] - 0.7) < 1e-9);
    assert.equal(resize(four(), [9], 0, 0.7).root.kind, "split", "no split there: nothing changes");
  }
  {
    const layout = sound(evenSplit(three(), []));
    assert.ok(layout.root.kind === "split", "evening out makes every kid of a split equal");
    if (layout.root.kind === "split")
      for (const share of layout.root.sizes) assert.ok(Math.abs(share - 1 / 3) < 1e-9);
  }
  const base = three();
  assert.equal(
    resize(base, [], 0, Number.NaN),
    base,
    "edges: a share that is not a number, a kid that is not there, a path through a group of tabs, a split that is a single path",
  );
  assert.equal(resize(base, [], 0, Number.POSITIVE_INFINITY), base);
  assert.equal(resize(base, [], -1, 0.3), base);
  assert.equal(resize(base, [], 2, 0.3), base, "the last kid has none after it");
  assert.deepEqual(
    resize(base, [0], 0, 0.3),
    base,
    "a path that ends in a group of tabs: nothing changes",
  );
  assert.deepEqual(resize(base, [0, 0], 0, 0.3), base);
  assert.equal(resize(tabsOnly(), [], 0, 0.3).root.kind, "tabs");
  assert.equal(evenSplit(tabsOnly(), []).root.kind, "tabs");
  assert.equal(
    show(evenSplit(four(), [0]).root),
    show(four().root),
    "a group of tabs has no sizes to even",
  );
  assert.ok(sound(evenSplit(four(), [2])));
  assert.equal(clampShare(0, 0.2), 0, "nothing to share");
});

test("test_a_saved_layout_comes_back_repaired_migrated_or_as_the_default_when_broken", () => {
  {
    const layout = sound(movePane(initial(), "git", "chat", "bottom"));
    const back = parseLayout(JSON.stringify(layout));
    assert.deepEqual(back, layout, "a saved layout comes back as it was saved");
  }
  {
    const dflt = initial();
    const bad: (string | null)[] = [
      null,
      "",
      "{",
      "[]",
      "null",
      "42",
      "{}",
      JSON.stringify({ root: null, closed: [] }),
      JSON.stringify({ root: { kind: "tabs", ids: [], active: "chat" }, closed: [] }),
      JSON.stringify({
        root: { kind: "tabs", ids: ["files", "work"], active: "files" },
        closed: [],
      }),
      JSON.stringify({ root: tabs(["chat", "chat"]), closed: [] }),
      JSON.stringify({ root: row(tabs(["chat"]), tabs(["chat"])), closed: [] }),
      JSON.stringify({
        root: { kind: "split", dir: "row", kids: [tabs(["chat"])], sizes: [1] },
        closed: [],
      }),
      JSON.stringify({
        root: {
          kind: "split",
          dir: "diag",
          kids: [tabs(["chat"]), tabs(["work"])],
          sizes: [0.5, 0.5],
        },
        closed: [],
      }),
      JSON.stringify({
        root: { kind: "split", dir: "row", kids: [tabs(["chat"]), tabs(["work"])], sizes: [1] },
        closed: [],
      }),
      JSON.stringify({
        root: { kind: "split", dir: "row", kids: [tabs(["chat"]), tabs(["work"])], sizes: [-1, 2] },
        closed: [],
      }),
      JSON.stringify({
        root: {
          kind: "split",
          dir: "row",
          kids: [tabs(["chat"]), tabs(["work"])],
          sizes: ["a", "b"],
        },
        closed: [],
      }),
      JSON.stringify({ root: tabs(["chat"]), closed: "work" }),
    ];
    for (const raw of bad) assert.deepEqual(parseLayout(raw), dflt, String(raw));
  }
  {
    const old = JSON.stringify({ root: row(tabs(["chat"]), tabs(["work"])), closed: [] });
    assert.equal(
      show(sound(parseLayout(old)).root),
      "row(chat,{work*,files,canvas,git})",
      "a pane the saved layout does not know and the human has not closed joins the tools, behind the shown one",
    );
    const kept = JSON.stringify({
      root: row(tabs(["chat"]), tabs(["git"])),
      closed: ["files", "work"],
    });
    const layout = sound(parseLayout(kept));
    assert.equal(
      show(layout.root),
      "row(chat,{git*,canvas})",
      "what the human closed is not brought back",
    );
    assert.deepEqual(layout.closed, ["files", "work"]);
  }
  {
    const ids = ["changes", "work", "files", "git", "office"] as PaneId[];
    const layout = sound(
      parseLayout(JSON.stringify({ root: row(tabs(["chat"]), tabs(ids)), closed: [] })),
    );
    assert.equal(
      show(layout.root),
      "row(chat,{work*,files,canvas,git})",
      "a new pane joins a saved group where its table has it, not past the last tab; the panes of before (Changes, now a part of Git, and Office, now a tab of the middle column) go, also the one that was shown",
    );
  }
  {
    const saved = JSON.stringify(closePane(initial(), "work"));
    const layout = sound(parseLayout(saved));
    assert.ok(
      layout.closed.includes("work"),
      "a pane the human closed stays closed when the layout is loaded",
    );
    assert.ok(!paneIds(layout.root).includes("work"));
  }
  {
    const saved = JSON.stringify({
      root: row(
        tabs(["files"]),
        tabs(["chat"]),
        tabs(["work", "terminal" as PaneId], "terminal" as PaneId),
      ),
      closed: ["git", "sheets"],
    });
    const layout = sound(parseLayout(saved));
    assert.equal(
      show(layout.root),
      "row({files*,canvas},chat,work)",
      "a saved pane that no longer exists is dropped and the rest kept",
    );
    assert.deepEqual(layout.closed, ["git"]);
  }
  {
    const layout = sound(
      parseLayout(JSON.stringify({ root: initial().root, closed: ["work", "git"] })),
    );
    assert.ok(
      paneIds(layout.root).includes("work"),
      "a pane both open and closed in the save is open",
    );
    assert.ok(paneIds(layout.root).includes("git"));
    assert.deepEqual(layout.closed, []);
  }
  const near = (sum: number): string =>
    JSON.stringify({
      root: {
        kind: "split",
        dir: "row",
        kids: [tabs(["chat"]), tabs(["work"])],
        sizes: [0.5, sum - 0.5],
      },
      closed: [],
    });
  assert.equal(
    show(sound(parseLayout(near(1 + 1e-7))).root).startsWith("row("),
    true,
    "edges: shares that miss one by a hair are kept, by more are not; a group whose active tab is no pane here is broken; text that is valid JSON of the wrong kind; a layout saved with only chat comes back with the others opened",
  );
  assert.deepEqual(parseLayout(near(1.01)), initial());
  assert.deepEqual(
    parseLayout(
      JSON.stringify({ root: { kind: "tabs", ids: ["chat"], active: "work" }, closed: [] }),
    ),
    initial(),
  );
  assert.deepEqual(
    parseLayout(
      JSON.stringify({ root: { kind: "tabs", ids: ["chat", 5], active: "chat" }, closed: [] }),
    ),
    initial(),
  );
  assert.deepEqual(parseLayout('"chat"'), initial());
  assert.deepEqual(parseLayout("true"), initial());
  const only = sound(parseLayout(JSON.stringify({ root: tabs(["chat"]), closed: [] })));
  assert.ok(["files", "chat", "work"].every((id) => paneIds(only.root).includes(id as PaneId)));
  assert.equal(
    show(initial(CHANNEL).root),
    "row(chat,changes)",
    "a chat channel has its own two panes: none of the others comes back into what it saved, or into its default",
  );
  assert.deepEqual(parseLayout(null, CHANNEL), initial(CHANNEL));
  const shut = JSON.stringify(closePane(initial(CHANNEL), "changes"));
  assert.deepEqual(parseLayout(shut, CHANNEL), { root: tabs(["chat"]), closed: ["changes"] });
});

test("test_a_narrow_screen_flattens_the_layout_and_a_default_group_keeps_the_shown_tab_in_front", () => {
  {
    const layout = sound(initial());
    const narrow = flatten(layout, "chat");
    assert.ok(
      narrow.root.kind === "tabs",
      "a narrow screen has one group with every open pane and chat active",
    );
    if (narrow.root.kind !== "tabs") return;
    assert.deepEqual([...narrow.root.ids].sort(), ["canvas", "chat", "files", "git", "work"]);
    assert.equal(narrow.root.active, "chat");
    assert.deepEqual([...onScreen(narrow)], ["chat"]);
    assert.equal(narrow.closed.length, 0);
    assert.deepEqual(
      [...onScreen(flatten(layout, "work"))],
      ["work"],
      "the pick of the narrow screen is honoured, a pane that is not open falls back to chat",
    );
    assert.deepEqual([...onScreen(flatten(layout, "canvas"))], ["canvas"]);
    assert.deepEqual([...onScreen(flatten(closePane(layout, "git"), "git"))], ["chat"]);
    assert.equal(
      show(layout.root),
      "row(chat,{work*,files,canvas,git})",
      "the wide layout was not touched",
    );
  }
  {
    const table = {
      ...PANES,
      files: { ...PANES.files, start: false },
      canvas: { ...PANES.canvas, start: false },
    } as const;
    const layout = sound(initial(WHOLE, table));
    assert.equal(
      show(layout.root),
      "row(chat,{work*,git})",
      "a pane can sit in a default group behind the tab that is shown; a table where only Work and Office start open: Work is first in the table, so it is the tab shown",
    );
    assert.deepEqual(layout.closed, ["files", "canvas"]);
    assert.deepEqual(
      [...onScreen(layout)].sort(),
      ["chat", "work"],
      "Office is open but not on screen",
    );
    assert.deepEqual(
      parseLayout(JSON.stringify(layout)),
      layout,
      "a save of that layout comes back the same",
    );
  }
  const solo = flatten(tabsOnly(), "work");
  assert.deepEqual(
    solo.root,
    { kind: "tabs", ids: ["chat"], active: "chat" },
    "edges: one pane alone, and a pick that is no pane at all falls back to chat",
  );
  assert.deepEqual([...onScreen(flatten(initial(), "nonsense" as PaneId))], ["chat"]);
});

test("test_tab_leaving_the_kept_pane_goes_to_the_neighbours_of_its_slot_not_to_the_end_of_the_page", () => {
  const kept = ["head", "slip", "log", "composer"];
  const order = [
    "bar",
    "chats",
    "chatTab",
    "chatMenu",
    "slot",
    "workTab",
    "work",
    ...kept,
    "sheet",
  ];
  const set = new Set(kept);
  assert.equal(
    nextOutsidePane(order, "slot", set, 1),
    "workTab",
    "the page in document order: the bar, the tree (Chats, the Chat tab with the slot, Work), then the kept content, then a sheet; Tab past the composer",
  );
  assert.equal(
    nextOutsidePane(order, "slot", set, -1),
    "chatMenu",
    "Shift+Tab before the chat head",
  );
  const right = [
    "bar",
    "chats",
    "workTab",
    "work",
    "chatTab",
    "chatMenu",
    "slot",
    ...kept,
    "sheet",
  ];
  assert.equal(
    nextOutsidePane(right, "slot", set, 1),
    "sheet",
    "Chat at the right edge: nothing follows its slot except its own content and the sheet",
  );
  assert.equal(nextOutsidePane(right, "slot", set, -1), "chatMenu");
  assert.equal(
    nextOutsidePane(["slot", "x", ...kept], "slot", set, -1),
    undefined,
    "Chat first on the screen: nothing before its slot",
  );
  assert.equal(nextOutsidePane(["slot", ...kept], "slot", set, 1), undefined);
  assert.equal(
    nextOutsidePane(["a", ...kept], "slot", set, 1),
    undefined,
    "no slot (Chat is away): nowhere to go",
  );
});
