import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { NotesJournal, noteHash } from "../src/core/notes_journal.ts";
import { temporaryFolder } from "./support/helpers.ts";

interface JournalFixture {
  readonly notes: string;
  readonly file: string;
  readonly journal: NotesJournal;
  readonly note: (name: string) => string;
}

function journalOverFreshNotes(): JournalFixture {
  const root = temporaryFolder();
  const notes = path.join(root, "memory");
  const file = path.join(root, "notes-journal.ndjson");
  mkdirSync(notes);
  let second = 1000;
  const journal = new NotesJournal(notes, file, () => ++second);
  return { notes, file, journal, note: (name: string): string => path.join(notes, name) };
}

test("test_sync_records_and_restore_puts_back", () => {
  const { journal, note } = journalOverFreshNotes();
  writeFileSync(note("a.md"), "one");
  journal.sync("developer · chat x");
  journal.sync("developer · chat x");
  writeFileSync(note("a.md"), "one\ntwo");
  journal.sync("developer · chat y");
  journal.sync("developer · chat y");
  const versions = journal.history("a.md");
  assert.deepEqual(
    versions.map((version) => [version.n, version.by, version.before, version.after]),
    [
      [2, "developer · chat y", "one", "one\ntwo"],
      [1, "developer · chat x", null, "one"],
    ],
  );
  {
    const { notes, file, journal, note } = journalOverFreshNotes();
    writeFileSync(note("a.md"), "one");
    journal.sync("run");
    rmSync(note("a.md"));
    journal.sync("hand");
    const again = new NotesJournal(notes, file);
    again.sync("restart");
    assert.deepEqual(
      again.history("a.md").map((version) => [version.by, version.before, version.after]),
      [
        ["hand", "one", null],
        ["run", null, "one"],
      ],
    );
  }
  {
    const { journal, note } = journalOverFreshNotes();
    writeFileSync(note("a.md"), "one");
    journal.sync("run");
    writeFileSync(note("a.md"), "one and a wrong claim");
    journal.sync("run");
    assert.equal(journal.restore("a.md", 2), true);
    assert.equal(readFileSync(note("a.md"), "utf-8"), "one");
    const [latest] = journal.history("a.md");
    assert.deepEqual([latest.n, latest.by, latest.after], [3, "you", "one"]);
    assert.equal(journal.restore("a.md", 1), true);
    assert.equal(existsSync(note("a.md")), false);
    assert.equal(journal.restore("a.md", 9), false);
  }
  {
    const root = temporaryFolder();
    const missing = new NotesJournal(path.join(root, "none"), path.join(root, "j.ndjson"));
    missing.sync("developer · chat x");
    assert.deepEqual(missing.history("a.md"), []);
    writeFileSync(path.join(root, "file"), "not a folder");
    const broken = new NotesJournal(path.join(root, "file"), path.join(root, "k.ndjson"));
    assert.throws(() => broken.sync("developer · chat x"), { code: "ENOTDIR" });
  }
});

test("test_stale_writes_removes_and_the_fifty_version_cap", () => {
  const { journal, note } = journalOverFreshNotes();
  assert.equal(journal.write("a.md", "mine", "not-a-hash"), "stale");
  assert.equal(journal.write("a.md", "first", null), "ok");
  const opened = noteHash("first");
  writeFileSync(note("a.md"), "an agent's line");
  assert.equal(journal.write("a.md", "second", opened), "stale");
  assert.equal(readFileSync(note("a.md"), "utf-8"), "an agent's line");
  assert.equal(journal.write("a.md", "second", noteHash("an agent's line")), "ok");
  assert.equal(journal.write("../a.md", "x", null), "bad");
  assert.deepEqual(
    journal.history("a.md").map((version) => [version.by, version.after]),
    [
      ["you", "second"],
      ["changed outside the panel", "an agent's line"],
      ["you", "first"],
    ],
  );
  {
    const { journal, note } = journalOverFreshNotes();
    assert.equal(journal.remove("a.md", "x"), "missing");
    writeFileSync(note("a.md"), "one");
    assert.equal(journal.remove("a.md", noteHash("older")), "stale");
    assert.equal(existsSync(note("a.md")), true);
    assert.equal(journal.remove("a.md", noteHash("one")), "ok");
    assert.equal(existsSync(note("a.md")), false);
  }
  {
    const { notes, file, journal, note } = journalOverFreshNotes();
    for (let i = 0; i < 55; i++) {
      writeFileSync(note("a.md"), `text ${"x".repeat(i)}`);
      journal.sync("run");
    }
    const versions = journal.history("a.md");
    assert.equal(versions.length, 50);
    assert.deepEqual([versions[0].n, versions[49].n], [55, 6]);
    assert.equal(readFileSync(file, "utf-8").trim().split("\n").length, 50);
    assert.equal(new NotesJournal(notes, file).history("a.md").length, 50);
  }
});
