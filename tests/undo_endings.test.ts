import assert from "node:assert/strict";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { endingLines, endingsText, Undo } from "../src/repo/undo.ts";
import { SequenceMatcher } from "../src/std/difflib.ts";
import { tmpDir } from "./support/helpers.ts";

/** What `edited()` names must be exactly what `restore()` leaves as it is. */
function parity(undo: Undo, expected: string[]) {
  const named = undo.edited();
  assert.deepEqual(named, expected);
  assert.deepEqual(undo.restore().left, expected);
}

test("test_edited_names_what_a_reject_leaves_also_for_a_file_the_task_deleted", () => {
  const setup = (human: (file: string) => void) => {
    const tmp = tmpDir();
    const repo = path.join(tmp, "repo");
    mkdirSync(repo);
    const file = path.join(repo, "a.txt");
    writeFileSync(file, "was here\n");
    const undo = new Undo(path.join(tmp, "undo"), repo);
    undo.keep(file);
    rmSync(file); // the task deletes it
    undo.seal(); // the run left nothing there
    human(file);
    return undo;
  };
  parity(
    setup(() => {}),
    [],
  ); // still gone: a Reject puts it back
  parity(
    setup((f) => writeFileSync(f, "human\n")),
    ["a.txt"],
  ); // recreated since: a Reject leaves it
  parity(
    setup((f) => writeFileSync(f, "was here\n")),
    [],
  ); // recreated as it was: nothing to put back
});

/** A repo with `a.txt` as it was, kept, then written as `after`; returns what the Undo says of it. */
function rewrite(before: string, after: string) {
  const tmp = tmpDir();
  const repo = path.join(tmp, "repo");
  mkdirSync(repo);
  const file = path.join(repo, "a.txt");
  writeFileSync(file, before);
  const undo = new Undo(path.join(tmp, "undo"), repo);
  undo.keep(file);
  writeFileSync(file, after);
  const [change] = undo.diffs();
  return { undo, repo, file, change, patch: undo.patch("a.txt") };
}

test("test_a_file_turned_from_crlf_to_lf_with_nothing_else_changed_says_so_and_has_no_hunk", () => {
  const { change, patch, undo } = rewrite("a\r\nb\r\nc\r\n", "a\nb\nc\n");
  assert.deepEqual(undo.changed(), ["a.txt"]); // the file differs
  assert.deepEqual([change.removed, change.added], [[], []]);
  assert.deepEqual(change.endings, [{ from: "CRLF", to: "LF", lines: 3 }]);
  assert.equal(endingLines(change.endings), 3);
  assert.equal(endingsText(change.endings), "Line endings changed: CRLF to LF, 3 lines");
  assert.deepEqual(patch?.lines, ["--- a.txt", "+++ a.txt"]); // no wall of -/+ lines
  assert.deepEqual(patch?.endings, change.endings);
});

test("test_an_edited_line_in_a_file_that_also_changes_endings_shows_only_that_line", () => {
  const { change, patch } = rewrite("a\r\nb\r\nc\r\n", "a\nB\nc\n");
  assert.deepEqual([change.removed, change.added], [["b"], ["B"]]);
  assert.deepEqual(change.endings, [{ from: "CRLF", to: "LF", lines: 2 }]); // the edited line is not counted twice
  assert.deepEqual(patch?.lines, [
    "--- a.txt",
    "+++ a.txt",
    "@@ -1,3 +1,3 @@",
    " a",
    "-b",
    "+B",
    " c",
  ]);
  assert.ok(!patch?.lines.join("").includes("\r")); // no `\r` is left on a line
});

test("test_a_file_turned_from_lf_to_crlf_says_so", () => {
  const { change, patch } = rewrite("a\nb\n", "a\r\nb\r\n");
  assert.deepEqual([change.removed, change.added], [[], []]);
  assert.equal(endingsText(change.endings), "Line endings changed: LF to CRLF, 2 lines");
  assert.deepEqual(patch?.lines, ["--- a.txt", "+++ a.txt"]);
});

test("test_a_file_with_mixed_endings_counts_each_kind_of_change_apart", () => {
  const { change } = rewrite("a\r\nb\nc\r\nd\n", "a\nb\r\nc\nd\n");
  assert.deepEqual(change.endings, [
    { from: "CRLF", to: "LF", lines: 2 },
    { from: "LF", to: "CRLF", lines: 1 },
  ]);
  assert.equal(
    endingsText(change.endings),
    "Line endings changed: CRLF to LF, 2 lines; LF to CRLF, 1 line",
  );
});

test("test_a_last_line_given_or_losing_its_ending_is_an_ending_change_too", () => {
  assert.equal(
    endingsText(rewrite("a\nb", "a\nb\n").change.endings),
    "Line endings changed: no line end to LF, 1 line",
  );
  assert.equal(
    endingsText(rewrite("a\nb\r\n", "a\nb").change.endings),
    "Line endings changed: CRLF to no line end, 1 line",
  );
});

test("test_a_file_whose_endings_did_not_change_has_none_and_counts_as_before", () => {
  const { change, patch } = rewrite("a\r\nb\r\n", "a\r\nX\r\nb\r\n");
  assert.deepEqual(change.endings, []);
  assert.deepEqual([change.removed, change.added], [[], ["X"]]);
  assert.equal(endingsText(change.endings), "");
  assert.deepEqual(patch?.lines, ["--- a.txt", "+++ a.txt", "@@ -1,2 +1,3 @@", " a", "+X", " b"]);
});

test("test_a_file_the_human_changed_after_the_run_is_the_one_a_reject_leaves", () => {
  const { undo, file } = rewrite("one\n", "two\n");
  assert.deepEqual(undo.edited(), ["a.txt"]); // not sealed: what the run left is not known, so a Reject would leave it
  undo.seal();
  assert.deepEqual(undo.edited(), []); // as the run left it
  writeFileSync(file, "human\n");
  assert.deepEqual(undo.edited(), ["a.txt"]);
  writeFileSync(file, "one\n"); // back as it was before the task: nothing to leave
  assert.deepEqual(undo.edited(), []);
  writeFileSync(file, "human\n");
  assert.deepEqual(undo.restore().left, ["a.txt"]); // what Reject does with it
});

test("test_a_file_that_has_not_moved_is_not_compared_again_and_one_that_has_is", (t) => {
  const opcodes = t.mock.method(SequenceMatcher.prototype, "getOpcodes");
  const { undo, file } = rewrite("a\nb\n", "a\nc\n");
  const old = new Date(Date.now() - 60_000);
  utimesSync(file, old, old); // it has rested for a minute
  const calls = () => opcodes.mock.callCount();
  const start = calls();
  assert.deepEqual(undo.diffs()[0].added, ["c"]);
  assert.deepEqual(undo.diffs()[0].added, ["c"]);
  assert.deepEqual(undo.diffs()[0].added, ["c"]);
  assert.equal(calls() - start, 1); // the later looks reused the first

  writeFileSync(file, "a\nc\nd\n"); // a new size
  utimesSync(file, old, old);
  assert.deepEqual(undo.diffs()[0].added, ["c", "d"]);
  assert.equal(calls() - start, 2);

  // a file written just now could be written again in the same tick with the same size: it is compared at every look
  writeFileSync(file, "a\nc\ne\n");
  assert.deepEqual(undo.diffs()[0].added, ["c", "e"]);
  writeFileSync(file, "a\nc\nf\n");
  assert.deepEqual(undo.diffs()[0].added, ["c", "f"]);
  assert.deepEqual(undo.diffs()[0].added, ["c", "f"]);
  assert.equal(calls() - start, 5);
});
