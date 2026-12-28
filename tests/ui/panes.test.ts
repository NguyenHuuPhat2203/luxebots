import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activate,
  beyond,
  CHANNEL,
  chatOnly,
  clampShare,
  close,
  even,
  flatten,
  groups,
  IDS,
  initial,
  type Layout,
  MIN_SHARE,
  move,
  moveToEdge,
  onScreen,
  open,
  PANES,
  type PaneId,
  paneIds,
  parse,
  resize,
  type Tree,
  zoneAt,
} from "../../ui/src/panes.ts";

/** A layout as one line: `row(a,b,col(c,d))`, a group of tabs `{a,b*}` (the active one starred), a lone pane by its name. */
const show = (t: Tree): string =>
  t.kind === "tabs"
    ? t.ids.length === 1
      ? t.ids[0]
      : `{${t.ids.map((i) => (i === t.active ? `${i}*` : i)).join(",")}}`
    : `${t.dir}(${t.kids.map(show).join(",")})`;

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
/** A layout whose `closed` lists, after the ones given, every pane that is not in the tree. */
const lay = (root: Tree, closed: PaneId[] = []): Layout => ({
  root,
  closed: [...closed, ...IDS.filter((id) => !paneIds(root).includes(id) && !closed.includes(id))],
});

/** Every invariant of a layout, checked on whatever an operation returned. */
function sound(l: Layout) {
  const ids = paneIds(l.root);
  assert.equal(new Set(ids).size, ids.length, `a pane is there twice: ${show(l.root)}`);
  assert.ok(ids.includes("chat"), "chat is always open");
  assert.ok(!l.closed.includes("chat"), "chat is never closed");
  for (const c of l.closed) assert.ok(!ids.includes(c), `${c} is both open and closed`);
  assert.equal(new Set(l.closed).size, l.closed.length);
  assert.deepEqual([...ids, ...l.closed].sort(), (Object.keys(PANES) as PaneId[]).sort());
  const walk = (t: Tree) => {
    if (t.kind === "tabs") {
      assert.ok(t.ids.length > 0, "an empty group");
      assert.ok(t.ids.includes(t.active), "the active tab is in its group");
      return;
    }
    assert.ok(t.kids.length >= 2, "a split with fewer than two kids");
    assert.equal(t.sizes.length, t.kids.length);
    assert.ok(Math.abs(t.sizes.reduce((a, b) => a + b, 0) - 1) < 1e-9, "sizes sum to 1");
    for (const s of t.sizes) assert.ok(s > 0);
    for (const k of t.kids) {
      if (k.kind === "split")
        assert.notEqual(k.dir, t.dir, "a split inside a split of its direction");
      walk(k);
    }
  };
  walk(l.root);
  return l;
}

// Four panes, every one a group of its own, for the operations that move them around (Files, Canvas and Preview are closed).
const four = () =>
  lay(row(tabs(["changes"]), tabs(["chat"]), col(tabs(["work"]), tabs(["office"]))));
const tabsOnly = () => lay(tabs(["chat"]), ["changes", "work", "office"]);
const three = () => lay(row(tabs(["changes"]), tabs(["chat"]), tabs(["work"])));
// The chat with the team alone beside it.
const quiet = () =>
  (["changes", "files", "git", "canvas", "preview", "office"] as const).reduce(close, initial());

test("test_the_default_layout_the_pane_table_the_tabs_on_screen_the_drop_zones_and_the_group_order_are_what_the_screen_shows", () => {
  // the default layout is the chat with its tools in one group beside it
  {
    const l = sound(initial());
    assert.equal(show(l.root), "row(chat,{work*,changes,files,git,canvas,preview,office})");
    assert.deepEqual(l.closed, []);
    assert.ok(l.root.kind === "split" && l.root.sizes[0] > l.root.sizes[1]); // the chat is the wide one
    // the team is the tab shown: the Office is open behind it, so its scene is not built
    assert.deepEqual([...onScreen(l)].sort(), ["chat", "work"]);
    // the tools put away: only the chat is drawn, and what is saved is the same
    assert.equal(show(chatOnly(l).root), "chat");
  }
  // only the active tab of each group is on screen
  {
    const l = lay(row(tabs(["changes", "work"], "work"), tabs(["chat", "office"], "chat")));
    assert.deepEqual([...onScreen(l)].sort(), ["chat", "work"]);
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
  assert.equal(zoneAt(0.25, 0.5), "center"); // the quarter is the zone's width, not its edge
  assert.equal(zoneAt(0.2, 0.1), "top"); // a corner goes to the nearer side
  assert.equal(zoneAt(0.1, 0.2), "left");
  assert.equal(zoneAt(-0.5, 0.5), "left"); // a pointer just outside still lands
  assert.equal(zoneAt(1.5, 0.5), "right");
  // the groups are listed in screen order
  {
    const l = lay(row(tabs(["changes"]), tabs(["chat", "work"]), col(tabs(["office"]))));
    assert.deepEqual(
      groups(l.root).map((g) => g.ids),
      [["changes"], ["chat", "work"], ["office"]],
    );
  }
  // edges: the drop zones at the exact quarter lines and at the corners
  assert.equal(zoneAt(0.25, 0.25), "center");
  assert.equal(zoneAt(0.2499, 0.5), "left");
  assert.equal(zoneAt(0.7501, 0.5), "right");
  assert.equal(zoneAt(0, 0), "left"); // a corner tie goes to the first side
  assert.equal(zoneAt(1, 1), "right");
  assert.equal(zoneAt(0.5, 1.5), "bottom");
});

test("test_moving_a_pane_joins_a_group_splits_one_or_pins_it_to_the_window_edge", () => {
  // dropping on the middle of a group joins its tabs
  {
    const l = sound(move(four(), "office", "work", "center"));
    assert.equal(show(l.root), "row(changes,chat,{work,office*})");
    const sole = sound(move(four(), "changes", "chat", "center"));
    assert.equal(show(sole.root), "row({chat,changes*},col(work,office))"); // the emptied group is gone, not left blank
  }
  // dropping on an edge splits the group that side and the pane is the new half
  {
    const side = (zone: "left" | "right" | "top" | "bottom") =>
      show(sound(move(four(), "office", "chat", zone)).root);
    assert.equal(side("left"), "row(changes,office,chat,work)");
    assert.equal(side("right"), "row(changes,chat,office,work)");
    assert.equal(side("top"), "row(changes,col(office,chat),work)");
    assert.equal(side("bottom"), "row(changes,col(chat,office),work)");
  }
  // a split next to one that runs the same way joins it and splits its share
  {
    const l = sound(move(four(), "changes", "work", "bottom"));
    assert.equal(show(l.root), "row(chat,col(work,changes,office))"); // not col(col(work,changes),office)
    const inner = l.root.kind === "split" ? l.root.kids[1] : null;
    assert.ok(inner?.kind === "split");
    if (inner?.kind !== "split") return;
    assert.deepEqual(inner.sizes, [0.25, 0.25, 0.5]); // work and changes share what work had
  }
  // a tab can leave its own group and dropping it on itself changes nothing
  {
    const joined = lay(row(tabs(["changes"]), tabs(["chat", "work"], "work")), ["office"]);
    const out = sound(move(joined, "work", "chat", "right"));
    assert.equal(show(out.root), "row(changes,chat,work)");
    assert.equal(move(joined, "work", "chat", "center"), joined); // its own group's middle
    assert.equal(move(joined, "work", "work", "left"), joined);
    const alone = four();
    assert.equal(move(alone, "changes", "changes", "right"), alone);
  }
  // a pane that is not open cannot be moved
  {
    const l = quiet();
    assert.equal(move(l, "office", "chat", "left"), l);
    assert.equal(move(l, "work", "office", "left"), l);
  }
  // moving to an edge of the window pins the pane there
  {
    const edge = (side: "left" | "right" | "top" | "bottom") =>
      show(sound(moveToEdge(four(), "work", side)).root);
    assert.equal(edge("left"), "row(work,changes,chat,office)");
    assert.equal(edge("right"), "row(changes,chat,office,work)");
    assert.equal(edge("top"), "col(work,row(changes,chat,office))");
    assert.equal(edge("bottom"), "col(row(changes,chat,office),work)");
    const l = quiet();
    assert.equal(
      moveToEdge(lay(tabs(["chat"]), ["changes", "work", "office"]), "chat", "left").root.kind,
      "tabs",
    ); // nothing else to pin beside
    assert.equal(show(sound(moveToEdge(l, "chat", "left")).root), "row(chat,work)");
  }
  // edges: a pane that is not open as the target, one pane left alone, a tab moved onto a group of its own kind
  const q = quiet();
  assert.equal(moveToEdge(q, "office", "left"), q);
  const lone = tabsOnly();
  assert.equal(move(lone, "chat", "chat", "left"), lone);
  assert.equal(moveToEdge(lone, "chat", "top"), lone);
  const joined = sound(move(four(), "work", "office", "center"));
  assert.equal(show(joined.root), "row(changes,chat,{office,work*})");
  assert.equal(
    show(sound(move(joined, "work", "changes", "top")).root),
    "row(col(work,changes),chat,office)",
  );
});

test("test_closing_a_pane_keeps_chat_gives_the_share_to_the_others_and_activates_another_tab", () => {
  // closing a pane puts it in the closed list and chat cannot be closed
  {
    const l = sound(close(four(), "office"));
    assert.equal(show(l.root), "row(changes,chat,work)"); // the split of one is gone
    assert.deepEqual(l.closed, ["files", "git", "canvas", "preview", "office"]);
    const f = four();
    assert.equal(close(f, "chat"), f);
    const shut = sound(close(close(f, "work"), "office"));
    assert.deepEqual(shut.closed.sort(), ["canvas", "files", "git", "office", "preview", "work"]);
    assert.equal(close(shut, "office"), shut); // already closed
  }
  // closing the active tab activates another of its group
  {
    const l = lay(row(tabs(["chat", "work", "office"], "work"), tabs(["changes"])));
    const out = sound(close(l, "work"));
    assert.equal(show(out.root), "row({chat*,office},changes)");
    assert.deepEqual(out.closed, ["files", "git", "canvas", "preview", "work"]);
  }
  // closing the last pane of a column gives its share to the others
  {
    const l = lay(col(tabs(["changes"]), tabs(["work"]), tabs(["office"])), []);
    const withChat = lay(row(tabs(["chat"]), l.root));
    const out = sound(close(withChat, "work"));
    const split = out.root;
    assert.ok(split.kind === "split");
    if (split.kind !== "split") return;
    const inner = split.kids[1];
    assert.ok(inner.kind === "split" && inner.sizes.length === 2);
    if (inner.kind === "split") assert.ok(Math.abs(inner.sizes[0] - 0.5) < 1e-9);
  }
  // edges: closing and reopening every pane but chat leaves only chat; a closed list keeps the order it was closed in
  let all = four();
  for (const id of ["changes", "work", "office"] as const) all = sound(close(all, id));
  assert.equal(show(all.root), "chat");
  assert.deepEqual(all.closed, ["files", "git", "canvas", "preview", "changes", "work", "office"]);
  assert.equal(close(all, "chat"), all);
});

test("test_opening_a_pane_puts_it_where_its_kind_lives_in_front_or_behind_the_shown_tab", () => {
  // a tool opens as a tab beside another one, in front
  {
    assert.equal(show(sound(open(quiet(), "office")).root), "row(chat,{work,office*})");
    assert.deepEqual(sound(open(quiet(), "office")).closed, [
      "changes",
      "files",
      "git",
      "canvas",
      "preview",
    ]);
    // with none open it takes the right edge
    const none = sound(close(quiet(), "work"));
    assert.equal(show(sound(open(none, "office")).root), "row(chat,office)");
  }
  // a pane that joins a group without being asked for stays behind the shown tab
  {
    const l = lay(tabs(["chat", "office"], "office"));
    assert.equal(show(open(l, "changes", false).root), "{chat,changes,office*}");
    assert.equal(show(open(l, "changes").root), "{chat,changes*,office}");
  }
  // opening an open pane brings its tab forward
  {
    const l = lay(row(tabs(["changes"]), tabs(["chat", "work"], "chat")), ["office"]);
    const out = sound(open(l, "work"));
    assert.equal(show(out.root), "row(changes,{chat,work*})");
    assert.equal(show(sound(activate(l, "work")).root), "row(changes,{chat,work*})");
    assert.equal(activate(l, "office"), l); // a closed pane has no tab to bring forward
  }
});

test("test_resizing_keeps_the_total_and_the_minimum_share_and_reaches_a_nested_split", () => {
  // resizing moves the boundary between two kids and keeps the total
  {
    const l = three();
    const out = sound(resize(l, [], 0, 0.3));
    assert.ok(out.root.kind === "split");
    if (out.root.kind !== "split" || l.root.kind !== "split") return;
    const [a, b, c] = out.root.sizes;
    assert.ok(Math.abs(a - 0.3) < 1e-9);
    assert.ok(Math.abs(a + b - (l.root.sizes[0] + l.root.sizes[1])) < 1e-9);
    assert.equal(c, l.root.sizes[2]); // the kid after the pair is untouched
  }
  // a kid never shrinks below its minimum share
  {
    const small = resize(three(), [], 1, 0);
    assert.ok(small.root.kind === "split" && small.root.sizes[1] > 0.05);
    const big = sound(resize(three(), [], 1, 5));
    assert.ok(big.root.kind === "split" && big.root.sizes[2] > 0.05);
  }
  // a drag clamps its share the way a resize does
  {
    // the splitter sizes the cells by hand while it is dragged, and `resize` commits the same share at the release
    assert.equal(clampShare(0.6, 0.3), 0.3);
    assert.equal(clampShare(0.6, -1), MIN_SHARE);
    assert.equal(clampShare(0.6, 5), 0.6 - MIN_SHARE);
    assert.equal(clampShare(0.1, 0.09), 0.05); // two kids that cannot both have the minimum share it between them
    const l = three();
    if (l.root.kind !== "split") return assert.fail("three panes are a split");
    const total = l.root.sizes[0] + l.root.sizes[1];
    for (const first of [-1, 0.05, 0.3, 5]) {
      const out = resize(l, [], 0, first);
      assert.ok(out.root.kind === "split" && out.root.sizes[0] === clampShare(total, first));
    }
  }
  // resizing reaches a split inside a split by its path
  {
    const l = sound(resize(four(), [2], 0, 0.7));
    assert.ok(l.root.kind === "split");
    if (l.root.kind !== "split") return;
    const inner = l.root.kids[2];
    assert.ok(inner.kind === "split" && Math.abs(inner.sizes[0] - 0.7) < 1e-9);
    assert.equal(resize(four(), [9], 0, 0.7).root.kind, "split"); // no split there: nothing changes
  }
  // evening out makes every kid of a split equal
  {
    const l = sound(even(three(), []));
    assert.ok(l.root.kind === "split");
    if (l.root.kind === "split")
      for (const s of l.root.sizes) assert.ok(Math.abs(s - 1 / 3) < 1e-9);
  }
  // edges: a share that is not a number, a kid that is not there, a path through a group of tabs, a split that is a single path
  const base = three();
  assert.equal(resize(base, [], 0, Number.NaN), base);
  assert.equal(resize(base, [], 0, Number.POSITIVE_INFINITY), base);
  assert.equal(resize(base, [], -1, 0.3), base);
  assert.equal(resize(base, [], 2, 0.3), base); // the last kid has none after it
  assert.deepEqual(resize(base, [0], 0, 0.3), base); // a path that ends in a group of tabs: nothing changes
  assert.deepEqual(resize(base, [0, 0], 0, 0.3), base);
  assert.equal(resize(tabsOnly(), [], 0, 0.3).root.kind, "tabs");
  assert.equal(even(tabsOnly(), []).root.kind, "tabs");
  assert.equal(show(even(four(), [0]).root), show(four().root)); // a group of tabs has no sizes to even
  assert.ok(sound(even(four(), [2])));
  assert.equal(clampShare(0, 0.2), 0); // nothing to share
});

test("test_a_saved_layout_comes_back_repaired_migrated_or_as_the_default_when_broken", () => {
  // a saved layout comes back as it was saved
  {
    const l = sound(move(initial(), "office", "chat", "bottom"));
    const back = parse(JSON.stringify(l));
    assert.deepEqual(back, l);
  }
  // a broken saved layout gives the default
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
        root: { kind: "tabs", ids: ["changes", "work"], active: "changes" },
        closed: [],
      }), // no chat
      JSON.stringify({ root: tabs(["chat", "chat"]), closed: [] }), // twice
      JSON.stringify({ root: row(tabs(["chat"]), tabs(["chat"])), closed: [] }),
      JSON.stringify({
        root: { kind: "split", dir: "row", kids: [tabs(["chat"])], sizes: [1] },
        closed: [],
      }), // one kid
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
    for (const raw of bad) assert.deepEqual(parse(raw), dflt, String(raw));
  }
  // a pane the saved layout does not know and the human has not closed joins the tools, behind the shown one
  {
    const old = JSON.stringify({ root: row(tabs(["chat"]), tabs(["work"])), closed: [] });
    assert.equal(
      show(sound(parse(old)).root),
      "row(chat,{work*,changes,files,git,canvas,preview,office})",
    );
    const kept = JSON.stringify({
      root: row(tabs(["chat"]), tabs(["office"])),
      closed: ["changes", "work"],
    });
    const l = sound(parse(kept));
    assert.equal(show(l.root), "row(chat,{office*,files,git,canvas,preview})"); // what the human closed is not brought back
    assert.deepEqual(l.closed, ["changes", "work"]);
  }
  // a new pane joins a saved group where its table has it, not past the last tab
  {
    const ids: PaneId[] = ["work", "changes", "files", "canvas", "office"];
    const l = sound(parse(JSON.stringify({ root: row(tabs(["chat"]), tabs(ids)), closed: [] })));
    assert.equal(show(l.root), "row(chat,{work*,changes,files,git,canvas,preview,office})");
  }
  // a pane the human closed stays closed when the layout is loaded
  {
    const saved = JSON.stringify(close(initial(), "work"));
    const l = sound(parse(saved));
    assert.ok(l.closed.includes("work"));
    assert.ok(!paneIds(l.root).includes("work"));
  }
  // a saved pane that no longer exists is dropped and the rest kept
  {
    const saved = JSON.stringify({
      root: row(
        tabs(["changes"]),
        tabs(["chat"]),
        tabs(["work", "terminal" as PaneId], "terminal" as PaneId),
      ),
      closed: ["office", "sheets"],
    });
    const l = sound(parse(saved));
    assert.equal(show(l.root), "row({changes*,files,git,canvas,preview},chat,work)");
    assert.deepEqual(l.closed, ["office"]);
  }
  // a pane both open and closed in the save is open
  {
    const l = sound(parse(JSON.stringify({ root: initial().root, closed: ["work", "office"] })));
    assert.ok(paneIds(l.root).includes("work"));
    assert.ok(paneIds(l.root).includes("office"));
    assert.deepEqual(l.closed, []);
  }
  // edges: shares that miss one by a hair are kept, by more are not; a group whose active tab is no pane here is broken;
  // text that is valid JSON of the wrong kind; a layout saved with only chat comes back with the others opened
  const near = (sum: number) =>
    JSON.stringify({
      root: {
        kind: "split",
        dir: "row",
        kids: [tabs(["chat"]), tabs(["work"])],
        sizes: [0.5, sum - 0.5],
      },
      closed: [],
    });
  assert.equal(show(sound(parse(near(1 + 1e-7))).root).startsWith("row("), true);
  assert.deepEqual(parse(near(1.01)), initial());
  assert.deepEqual(
    parse(JSON.stringify({ root: { kind: "tabs", ids: ["chat"], active: "work" }, closed: [] })),
    initial(),
  );
  assert.deepEqual(
    parse(JSON.stringify({ root: { kind: "tabs", ids: ["chat", 5], active: "chat" }, closed: [] })),
    initial(),
  );
  assert.deepEqual(parse('"chat"'), initial());
  assert.deepEqual(parse("true"), initial());
  const only = sound(parse(JSON.stringify({ root: tabs(["chat"]), closed: [] })));
  assert.ok(["changes", "chat", "work"].every((id) => paneIds(only.root).includes(id as PaneId)));
  // a chat channel has its own two panes: none of the others comes back into what it saved, or into its default
  assert.equal(show(initial(CHANNEL).root), "row(chat,changes)");
  assert.deepEqual(parse(null, CHANNEL), initial(CHANNEL));
  const shut = JSON.stringify(close(initial(CHANNEL), "changes"));
  assert.deepEqual(parse(shut, CHANNEL), { root: tabs(["chat"]), closed: ["changes"] });
});

test("test_a_narrow_screen_flattens_the_layout_and_a_default_group_keeps_the_shown_tab_in_front", () => {
  // a narrow screen has one group with every open pane and chat active
  {
    const l = sound(initial());
    const n = flatten(l, "chat");
    assert.ok(n.root.kind === "tabs");
    if (n.root.kind !== "tabs") return;
    assert.deepEqual([...n.root.ids].sort(), [
      "canvas",
      "changes",
      "chat",
      "files",
      "git",
      "office",
      "preview",
      "work",
    ]);
    assert.equal(n.root.active, "chat");
    assert.deepEqual([...onScreen(n)], ["chat"]);
    assert.equal(n.closed.length, 0);
    // the pick of the narrow screen is honoured, a pane that is not open falls back to chat
    assert.deepEqual([...onScreen(flatten(l, "work"))], ["work"]);
    assert.deepEqual([...onScreen(flatten(l, "preview"))], ["preview"]);
    assert.deepEqual([...onScreen(flatten(close(l, "office"), "office"))], ["chat"]);
    // the wide layout was not touched
    assert.equal(show(l.root), "row(chat,{work*,changes,files,git,canvas,preview,office})");
  }
  // a pane can sit in a default group behind the tab that is shown
  {
    // a table where only Work and Office start open: Work is first in the table, so it is the tab shown
    const table = {
      ...PANES,
      changes: { ...PANES.changes, start: false },
      files: { ...PANES.files, start: false },
      git: { ...PANES.git, start: false },
      canvas: { ...PANES.canvas, start: false },
      preview: { ...PANES.preview, start: false },
      office: PANES.office,
    } as const;
    const l = sound(initial(IDS, table));
    assert.equal(show(l.root), "row(chat,{work*,office})");
    assert.deepEqual(l.closed, ["changes", "files", "git", "canvas", "preview"]);
    assert.deepEqual([...onScreen(l)].sort(), ["chat", "work"]); // Office is open but not on screen
    // a save of that layout comes back the same
    assert.deepEqual(parse(JSON.stringify(l)), l);
  }
  // edges: one pane alone, and a pick that is no pane at all falls back to chat
  const solo = flatten(tabsOnly(), "work");
  assert.deepEqual(solo.root, { kind: "tabs", ids: ["chat"], active: "chat" });
  assert.deepEqual([...onScreen(flatten(initial(), "nonsense" as PaneId))], ["chat"]);
});

test("test_tab_leaving_the_kept_pane_goes_to_the_neighbours_of_its_slot_not_to_the_end_of_the_page", () => {
  // the page in document order: the bar, the tree (Chats, the Chat tab with the slot, Work), then the kept content, then a sheet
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
  assert.equal(beyond(order, "slot", set, 1), "workTab"); // Tab past the composer
  assert.equal(beyond(order, "slot", set, -1), "chatMenu"); // Shift+Tab before the chat head
  // Chat at the right edge: nothing follows its slot except its own content and the sheet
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
  assert.equal(beyond(right, "slot", set, 1), "sheet");
  assert.equal(beyond(right, "slot", set, -1), "chatMenu");
  // Chat first on the screen: nothing before its slot
  assert.equal(beyond(["slot", "x", ...kept], "slot", set, -1), undefined);
  assert.equal(beyond(["slot", ...kept], "slot", set, 1), undefined);
  assert.equal(beyond(["a", ...kept], "slot", set, 1), undefined); // no slot (Chat is away): nowhere to go
});
