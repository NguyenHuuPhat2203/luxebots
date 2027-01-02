import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHAT,
  type ColumnTab,
  fileTab,
  keepTab,
  moved,
  names,
  openFigure,
  openFile,
  openView,
  readTabs,
  renamed,
  tabAfterClosing,
} from "../../ui/src/middle_tabs.ts";

const page = (id: string, url: string, title?: string): ColumnTab => ({
  kind: "web",
  id,
  url,
  title,
});
function labelOf(tab: ColumnTab): string {
  if (tab.kind === "view") return tab.id;
  if (tab.kind !== "file") return tab.url;
  return tab.loose ? `(${tab.file})` : tab.file;
}
const show = (tabs: readonly ColumnTab[]): string => tabs.map(labelOf).join(" ");

test("test_a_file_looked_at_gives_its_tab_to_the_next_one_until_it_is_kept", () => {
  let tabs = openFile([], "a.ts", true);
  tabs = openFile(tabs, "src/b.ts", true);
  assert.equal(
    show(tabs),
    "(src/b.ts)",
    "The tabs as the strip has them: a file only looked at in brackets.",
  );
  tabs = keepTab(tabs, fileTab("src/b.ts"));
  tabs = openFile([...tabs, page("w", "http://localhost:1/")], "c.ts", true);
  assert.equal(
    show(tabs),
    "src/b.ts http://localhost:1/ (c.ts)",
    "changed by hand, or double-clicked",
  );
  assert.equal(
    show(openFile(tabs, "src/b.ts", true)),
    show(tabs),
    "one that is open stays where it is, looked at again or not",
  );
  assert.equal(show(openFile(tabs, "c.ts", false)), "src/b.ts http://localhost:1/ c.ts");
  assert.equal(
    show(renamed(tabs, "c.ts", "lib/c.ts")),
    "src/b.ts http://localhost:1/ (lib/c.ts)",
    "a file with a new name keeps its place, and there is one tab of it",
  );
  assert.equal(show(renamed(tabs, "c.ts", "src/b.ts")), "http://localhost:1/ (src/b.ts)");
  assert.equal(show(renamed(tabs, "none.ts", "src/b.ts")), show(tabs));
  tabs = openFile([...tabs, page("x", "http://localhost:2/")], "d.ts", true);
  assert.equal(
    show(tabs),
    "src/b.ts http://localhost:1/ (d.ts) http://localhost:2/",
    "the next one takes the place of the one looked at, not the end",
  );
  assert.equal(
    show(openFile(tabs, "e.ts", false))
      .split(" ")
      .at(-1),
    "e.ts",
  );
  assert.equal(show(keepTab(tabs, "w")), show(tabs), "a page is always kept");
});

test("test_closing_shows_the_next_tab_and_two_files_of_one_name_say_their_folder", () => {
  const tabs = ["src/index.ts", "a.md", "index.ts"].reduce<ColumnTab[]>(
    (now, f) => openFile(now, f, false),
    [],
  );
  assert.equal(tabAfterClosing(tabs, tabs[0].id), tabs[1].id);
  assert.equal(tabAfterClosing(tabs, tabs[2].id), tabs[1].id);
  assert.equal(tabAfterClosing(tabs.slice(0, 1), tabs[0].id), CHAT);
  const all = [...tabs, page("1", "http://localhost:5173/a"), page("2", ""), page("3", "", "Shop")];
  assert.deepEqual(
    names(all).map((n) => [n.name, n.folder]),
    [
      ["index.ts", "src"],
      ["a.md", ""],
      ["index.ts", "."],
      ["localhost:5173", ""],
      ["New page", ""],
      ["Shop", ""],
    ],
  );
  assert.equal(names(moved(all, "2", { url: "https://a.dev/x", title: "A" }))[4].name, "A");
  assert.deepEqual(moved(all, tabs[0].id, { url: "http://x" }), all, "a file goes nowhere");
});

test("test_saved_tabs_come_back_and_what_is_not_one_is_left_out", () => {
  const files = [...openFile([], "a.ts", true), page("w", "http://localhost:1/", "T")];
  const tabs = openView(openView(files, "graph"), "graph");
  assert.equal(show(tabs), "(a.ts) http://localhost:1/ graph", "asked for twice, there once");
  assert.equal(names(tabs)[2].name, "Git graph");
  const two = openFigure(openFigure(tabs, "/api/canvas/a.png", "Loss"), "/api/canvas/b.png");
  assert.equal(
    show(two),
    "(a.ts) http://localhost:1/ graph /api/canvas/b.png",
    "one tab for every figure",
  );
  assert.deepEqual([names(two)[3].name, two.length], ["Figure", 4]);
  assert.deepEqual(
    readTabs(JSON.stringify({ "r|c": two }))["r|c"].map((t) => t.kind),
    ["file", "web", "view", "figure"],
  );
  assert.deepEqual(readTabs(JSON.stringify({ "r|c": tabs })), { "r|c": tabs });
  for (const raw of [null, "", "{", "[]", "3", '"x"', "null"])
    assert.deepEqual(readTabs(raw), {}, String(raw));
  const bad = [
    null,
    1,
    { kind: "file", id: "x" },
    { kind: "web", url: "u" },
    { kind: "term", id: "t" },
    { kind: "view", id: "attic" },
  ];
  assert.deepEqual(readTabs(JSON.stringify({ a: [...bad, tabs[0]], b: bad, c: "no" })), {
    a: [tabs[0]],
  });
});
