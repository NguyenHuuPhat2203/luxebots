import assert from "node:assert/strict";
import { test } from "node:test";
import type { GitCommit, GitRef } from "../../src/core/wire.ts";
import {
  branchLists,
  branchName,
  chipsAt,
  graphRows,
  HUES,
  linePath,
  room,
} from "../../ui/src/commit_graph.ts";

/** `"d>b,c"`: the commit d, whose parents are b and c. */
const history = (...rows: string[]): GitCommit[] =>
  rows.map((r) => {
    const [id, parents] = r.split(">");
    return { id, parents: parents ? parents.split(",") : [], subject: id, author: "An", at: 0 };
  });

/** Each row as its dot's lane and its lines, `*` for the dot: `0 0-* *-0 *-1`. */
const drawn = (...rows: string[]) =>
  graphRows(history(...rows)).map((r) =>
    [r.lane, ...r.lines.map((l) => `${l.from ?? "*"}-${l.to ?? "*"}`)].join(" "),
  );

test("test_the_graph_draws_each_line_down_to_the_commit_it_waits_for", () => {
  for (const [what, rows, want] of [
    ["one line", ["c>b", "b>a", "a"], ["0 *-0", "0 0-* *-0", "0 0-*"]],
    [
      "a branch merged back",
      ["m>b,s", "s>a", "b>a", "a"],
      ["0 *-0 *-1", "1 0-0 1-* *-1", "0 0-* 1-1 *-0", "0 0-* 1-*"], // both lines turn into the commit they began at
    ],
    ["two tips of one commit", ["x>a", "y>a", "a"], ["0 *-0", "1 0-0 *-1", "0 0-* 1-*"]],
    [
      "a lane that ended is used again",
      ["x>a", "y", "z>a", "a"],
      ["0 *-0", "1 0-0", "1 0-0 *-1", "0 0-* 1-*"],
    ],
    [
      "three parents",
      ["m>a,b,c", "c", "b", "a"],
      ["0 *-0 *-1 *-2", "2 0-0 1-1 2-*", "1 0-0 1-*", "0 0-*"],
    ],
    ["a parent further down than what was read", ["b>a"], ["0 *-0"]],
    ["nothing", [], []],
  ] as [string, string[], string[]][])
    assert.deepEqual(drawn(...rows), want, what);
});

test("test_a_line_keeps_its_colour_and_its_row_says_how_wide_it_is", () => {
  const rows = graphRows(history("m>b,s", "s>a", "b>a", "a"));
  assert.deepEqual(
    rows.map((r) => [r.hue, r.lanes]),
    [
      [0, 2],
      [1, 2],
      [0, 2],
      [0, 2],
    ],
  );
  const many = graphRows(history(...Array.from({ length: 20 }, (_, i) => `t${i}>root`)));
  assert.ok(many.every((r) => r.hue < HUES && r.lanes <= 7)); // the seventh and later join a line that is there
  assert.equal(many.slice(1).filter((r) => r.hue === 0).length, 0); // the first line's colour is its own
  // the words beside the graph keep the room of the widest row near them
  assert.deepEqual(room(graphRows(history("m>b,s", "s>b", "b>a", "a")), 1), [2, 2, 2, 2]);
  assert.deepEqual(room(graphRows(history("c>b", "b>a", "a")), 1), [1, 1, 1]);
});

test("test_the_lines_of_two_rows_meet_at_their_edge_and_turn_into_the_dot_with_a_round_corner", () => {
  const s = { row: 28, lane: 12 };
  const path = (from: number | null, to: number | null, dot: number) =>
    linePath({ from, to, hue: 0 }, dot, s);
  assert.equal(path(0, 0, 1), "M8 0V28"); // it passes
  assert.equal(path(0, null, 0), "M8 0V14"); // it ends at the dot
  assert.equal(path(null, 0, 0), "M8 14V28"); // it starts there
  assert.equal(path(2, null, 0), "M32 0V2Q32 14 20 14H8"); // from the right into the dot
  assert.equal(path(null, 1, 0), "M8 14H8Q20 14 20 26V28"); // from the dot one lane to the right
  assert.equal(path(0, null, 1), "M8 0V2Q8 14 20 14H20"); // from the left
});

const ref = (full: string, id: string, over: Partial<GitRef> = {}): GitRef => {
  const [, area, name] = /^refs\/(\w+)\/(.+)$/.exec(full) ?? [];
  const kind = { heads: "branch", remotes: "remote", tags: "tag" }[area] as GitRef["kind"];
  return { ref: full, name, kind, id, at: 0, ...over };
};
const follows = (name: string) => ({ follows: { name, ahead: 0, behind: 0 } });

const REFS = [
  ref("refs/tags/v1", "1"),
  ref("refs/remotes/origin/main", "1"),
  ref("refs/remotes/origin/team/x", "2"),
  ref("refs/heads/fix", "1"),
  ref("refs/heads/main", "1", follows("origin/main")),
  ref("refs/heads/old", "2", follows("origin/main")),
  ref("refs/remotes/origin/fix", "3"),
];

test("test_a_commit_names_its_branches_the_one_you_are_on_first_and_a_remote_twin_once", () => {
  const at = chipsAt(REFS, "main");
  const said = (id: string) =>
    at.get(id)?.map((c) => c.ref.name + (c.here ? "!" : "") + (c.same ? "=" : ""));
  assert.deepEqual(said("1"), ["main!=", "fix", "v1"]);
  assert.deepEqual(said("2"), ["old", "origin/team/x"]); // follows origin/main, which is elsewhere
  assert.deepEqual(said("3"), ["origin/fix"]);
});

test("test_the_branch_list_has_yours_first_and_only_the_remote_ones_you_have_not", () => {
  const names = (q?: string) => {
    const l = branchLists(REFS, "main", q);
    return [l.local.map((r) => r.name), l.remote.map((r) => r.name)];
  };
  assert.deepEqual(names(), [["main", "fix", "old"], ["origin/team/x"]]);
  assert.deepEqual(names(" TEAM x"), [[], ["origin/team/x"]]);
  assert.deepEqual(names("nothing"), [[], []]);
  assert.equal(branchName("  sửa nút  gửi "), "sửa-nút-gửi");
});
