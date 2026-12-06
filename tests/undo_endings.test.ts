import assert from "node:assert/strict";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { endingLines, endingsText, Undo } from "../src/repo/undo.ts";
import { SequenceMatcher } from "../src/std/difflib.ts";
import { tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

/** What `edited()` names must be exactly what `restore()` leaves as it is. */
function parity(undo: Undo, expected: string[]) {
  const named = undo.edited();
  assert.deepEqual(named, expected);
  assert.deepEqual(undo.restore().left, expected);
}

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

test("test_edited_names_what_a_reject_leaves", () => {
  {
    // edited names what a reject leaves also for a file the task deleted
    freshHome();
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
  }
  {
    // a file the human changed after the run is the one a reject leaves
    freshHome();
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
  }
});

test("test_a_diff_says_every_ending_change_apart_from_the_edits_and_splits_edits_far_apart_into_hunks", () => {
  {
    // a file turned from crlf to lf with nothing else changed says so and has no hunk
    freshHome();
    const { change, patch, undo } = rewrite("a\r\nb\r\nc\r\n", "a\nb\nc\n");
    assert.deepEqual(undo.changed(), ["a.txt"]); // the file differs
    assert.deepEqual([change.removed, change.added], [[], []]);
    assert.deepEqual(change.endings, [{ from: "CRLF", to: "LF", lines: 3 }]);
    assert.equal(endingLines(change.endings), 3);
    assert.equal(endingsText(change.endings), "Line endings changed: CRLF to LF, 3 lines");
    assert.deepEqual(patch?.lines, ["--- a.txt", "+++ a.txt"]); // no wall of -/+ lines
    assert.deepEqual(patch?.endings, change.endings);
  }
  {
    // an edited line in a file that also changes endings shows only that line
    freshHome();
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
  }
  {
    // a file turned from lf to crlf says so
    freshHome();
    const { change, patch } = rewrite("a\nb\n", "a\r\nb\r\n");
    assert.deepEqual([change.removed, change.added], [[], []]);
    assert.equal(endingsText(change.endings), "Line endings changed: LF to CRLF, 2 lines");
    assert.deepEqual(patch?.lines, ["--- a.txt", "+++ a.txt"]);
  }
  {
    // a file with mixed endings counts each kind of change apart
    freshHome();
    const { change } = rewrite("a\r\nb\nc\r\nd\n", "a\nb\r\nc\nd\n");
    assert.deepEqual(change.endings, [
      { from: "CRLF", to: "LF", lines: 2 },
      { from: "LF", to: "CRLF", lines: 1 },
    ]);
    assert.equal(
      endingsText(change.endings),
      "Line endings changed: CRLF to LF, 2 lines; LF to CRLF, 1 line",
    );
  }
  // a last line given or losing its ending is an ending change too
  assert.equal(
    endingsText(rewrite("a\nb", "a\nb\n").change.endings),
    "Line endings changed: no line end to LF, 1 line",
  );
  assert.equal(
    endingsText(rewrite("a\nb\r\n", "a\nb").change.endings),
    "Line endings changed: CRLF to no line end, 1 line",
  );
  {
    // a file whose endings did not change has none and counts as before
    freshHome();
    const { change, patch } = rewrite("a\r\nb\r\n", "a\r\nX\r\nb\r\n");
    assert.deepEqual(change.endings, []);
    assert.deepEqual([change.removed, change.added], [[], ["X"]]);
    assert.equal(endingsText(change.endings), "");
    assert.deepEqual(patch?.lines, ["--- a.txt", "+++ a.txt", "@@ -1,2 +1,3 @@", " a", "+X", " b"]);
  }
  {
    // two edits far apart are two hunks, each with three lines of context and nothing between
    freshHome();
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    const after = [...lines];
    after[1] = "TWO";
    after[27] = "TWENTY-EIGHT";
    const { change, patch } = rewrite(`${lines.join("\n")}\n`, `${after.join("\n")}\n`);
    assert.deepEqual(
      [change.removed, change.added],
      [
        ["line 2", "line 28"],
        ["TWO", "TWENTY-EIGHT"],
      ],
    );
    assert.deepEqual(patch?.lines, [
      "--- a.txt",
      "+++ a.txt",
      "@@ -1,5 +1,5 @@",
      " line 1",
      "-line 2",
      "+TWO",
      " line 3",
      " line 4",
      " line 5",
      "@@ -25,6 +25,6 @@",
      " line 25",
      " line 26",
      " line 27",
      "-line 28",
      "+TWENTY-EIGHT",
      " line 29",
      " line 30",
    ]);
  }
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
