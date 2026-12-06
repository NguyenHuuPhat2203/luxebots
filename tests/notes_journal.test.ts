import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { hash, NotesJournal } from "../src/core/notes_journal.ts";
import { tmpDir } from "./support/helpers.ts";

/** A journal over a fresh notes folder, with a clock that counts one second per call. */
function setup() {
  const root = tmpDir();
  const notes = path.join(root, "memory");
  const file = path.join(root, "notes-journal.ndjson");
  mkdirSync(notes);
  let t = 1000;
  const journal = new NotesJournal(notes, file, () => ++t);
  return { notes, file, journal, note: (name: string) => path.join(notes, name) };
}

test("test_sync_records_a_change_once_and_nothing_when_nothing_changed", () => {
  const { journal, note } = setup();
  writeFileSync(note("a.md"), "one");
  journal.sync("developer · chat x");
  journal.sync("developer · chat x");
  writeFileSync(note("a.md"), "one\ntwo");
  journal.sync("developer · chat y");
  journal.sync("developer · chat y");
  const versions = journal.history("a.md");
  assert.deepEqual(
    versions.map((v) => [v.n, v.by, v.before, v.after]),
    [
      [2, "developer · chat y", "one", "one\ntwo"],
      [1, "developer · chat x", null, "one"],
    ],
  );
});

test("test_sync_records_a_deleted_note_and_a_new_run_of_the_journal_remembers_it", () => {
  const { notes, file, journal, note } = setup();
  writeFileSync(note("a.md"), "one");
  journal.sync("run");
  rmSync(note("a.md"));
  journal.sync("hand");
  const again = new NotesJournal(notes, file);
  again.sync("restart"); // nothing differs from what the file knew
  assert.deepEqual(
    again.history("a.md").map((v) => [v.by, v.before, v.after]),
    [
      ["hand", "one", null],
      ["run", null, "one"],
    ],
  );
});

test("test_restore_puts_the_text_before_a_version_back_and_deletes_a_note_that_was_new", () => {
  const { journal, note } = setup();
  writeFileSync(note("a.md"), "one");
  journal.sync("run");
  writeFileSync(note("a.md"), "one and a wrong claim");
  journal.sync("run");
  assert.equal(journal.restore("a.md", 2), true);
  assert.equal(readFileSync(note("a.md"), "utf-8"), "one");
  const [latest] = journal.history("a.md");
  assert.deepEqual([latest.n, latest.by, latest.after], [3, "you", "one"]);
  assert.equal(journal.restore("a.md", 1), true); // version 1 made it
  assert.equal(existsSync(note("a.md")), false);
  assert.equal(journal.restore("a.md", 9), false);
});

test("test_a_write_over_a_note_changed_since_it_was_opened_is_stale_and_leaves_it", () => {
  const { journal, note } = setup();
  assert.equal(journal.write("a.md", "mine", "not-a-hash"), "stale"); // it was not there
  assert.equal(journal.write("a.md", "first", null), "ok");
  const opened = hash("first");
  writeFileSync(note("a.md"), "an agent's line"); // after the human opened it
  assert.equal(journal.write("a.md", "second", opened), "stale");
  assert.equal(readFileSync(note("a.md"), "utf-8"), "an agent's line");
  assert.equal(journal.write("a.md", "second", hash("an agent's line")), "ok");
  assert.equal(journal.write("../a.md", "x", null), "bad");
  assert.deepEqual(
    journal.history("a.md").map((v) => [v.by, v.after]),
    [
      ["you", "second"],
      ["changed outside the panel", "an agent's line"],
      ["you", "first"],
    ],
  );
});

test("test_remove_needs_the_hash_the_human_saw_and_says_missing_for_no_note", () => {
  const { journal, note } = setup();
  assert.equal(journal.remove("a.md", "x"), "missing");
  writeFileSync(note("a.md"), "one");
  assert.equal(journal.remove("a.md", hash("older")), "stale");
  assert.equal(existsSync(note("a.md")), true);
  assert.equal(journal.remove("a.md", hash("one")), "ok");
  assert.equal(existsSync(note("a.md")), false);
});

test("test_the_journal_keeps_fifty_versions_of_a_note_and_numbers_on", () => {
  const { notes, file, journal, note } = setup();
  for (let i = 0; i < 55; i++) {
    writeFileSync(note("a.md"), `text ${"x".repeat(i)}`); // the size changes, so each is seen
    journal.sync("run");
  }
  const versions = journal.history("a.md");
  assert.equal(versions.length, 50);
  assert.deepEqual([versions[0].n, versions[49].n], [55, 6]);
  assert.equal(readFileSync(file, "utf-8").trim().split("\n").length, 50);
  assert.equal(new NotesJournal(notes, file).history("a.md").length, 50);
});
