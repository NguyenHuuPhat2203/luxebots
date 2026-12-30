import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { ChangeData, ChannelMessage, SlipKind, SlipMessage } from "../../src/core/wire.ts";
import { diffLines } from "../../ui/src/blocks.ts";
import {
  type Change,
  changeSlip,
  fileNotes,
  follow,
  inOrder,
  type LineNote,
  Loader,
  lineNotesText,
  numbered,
  spotOf,
  totals,
  touches,
} from "../../ui/src/change_view.ts";
import { checkText } from "../../ui/src/format.ts";

const trace = (
  kind: "diff" | "tool_result" | "tool_use" | "text" | "delta",
  chat = "web:1",
): ChannelMessage => ({
  type: "trace",
  channel: chat,
  role: "developer",
  kind,
  text: "",
});
const slip = (kind: SlipKind, chat = "web:1"): SlipMessage =>
  kind === "gate"
    ? { type: "ask", kind, key: "gate:1", channel: chat, gate: "plan", text: "", taskId: null }
    : { type: "ask", kind, key: `${kind}:1`, channel: chat, gate: null, text: "", taskId: null };
const decision = (kind: SlipKind, chat = "web:1"): ChannelMessage => ({
  type: "decision",
  kind,
  key: `${kind}:1`,
  channel: chat,
  gate: kind === "gate" ? "plan" : null,
  taskId: null,
  approved: true,
});

test("test_the_change_is_asked_again_when_a_turn_a_slip_or_a_written_file_says_so", () => {
  assert.equal(touches({ type: "turn", channel: "web:1", running: true }, "web:1"), true);
  assert.equal(
    touches({ type: "turn", channel: "web:1", running: false, ended: "done" }, "web:1"),
    true,
  );
  assert.equal(touches({ type: "turn", channel: "web:2", running: true }, "web:1"), false);
  assert.equal(touches(slip("change"), "web:1"), true);
  assert.equal(touches(decision("change"), "web:1"), true); // approved, rejected or withdrawn
  assert.equal(touches(slip("tool"), "web:1"), false);
  assert.equal(touches(slip("gate"), "web:1"), false);
  assert.equal(touches(decision("tool"), "web:1"), false);
  assert.equal(touches(slip("change", "web:2"), "web:1"), false); // another chat's change
  assert.equal(touches(trace("diff"), "web:1"), true); // an Edit or Write result
  for (const kind of ["tool_result", "tool_use", "text", "delta"] as const) {
    assert.equal(touches(trace(kind), "web:1"), false, kind);
  }
  assert.equal(touches(trace("diff", "web:2"), "web:1"), false);
  assert.equal(touches({ type: "notify", channel: "web:1", text: "hi" }, "web:1"), false);
  assert.equal(touches({ type: "human", channel: "web:1", text: "hi" }, "web:1"), false);
  // no other kind of line asks again, in this chat or another
  const others: ChannelMessage[] = [
    { type: "state", channel: "web:1", state: "x", costUsd: 0, chat: null },
    { type: "reset", channel: "web:1" },
    {
      type: "job",
      channel: "web:1",
      job: "t",
      kind: "check",
      label: "t",
      status: "running",
      started: 1,
    },
  ];
  for (const m of others) assert.equal(touches(m, "web:1"), false, m.type);
  assert.equal(touches({ type: "turn", channel: "", running: true }, ""), true); // the chat with no name
});

test("test_a_change_says_its_totals_checks_and_the_notes_its_counts_leave_out", () => {
  assert.deepEqual(totals([]), { added: 0, removed: 0 });
  assert.deepEqual(
    totals([file({ file: "a", added: 3, removed: 1 }), file({ file: "b", added: 2, removed: 0 })]),
    { added: 5, removed: 1 },
  );
  assert.equal(checkText({ name: "tests", ok: true }), "tests passed");
  assert.equal(checkText({ name: "lint", ok: false }), "lint failed");
  assert.equal(checkText({ name: "build", ok: null }), "build not run");
  // a file row says what its counts leave out
  {
    assert.deepEqual(fileNotes(file({ added: 2 })), []);
    const [eol, ...rest] = fileNotes(file({ endings: 240 }));
    assert.equal(eol.word, "line endings");
    assert.match(eol.title, /line endings of 240 lines changed/);
    assert.deepEqual(rest, []);
    assert.match(fileNotes(file({ endings: 1 }))[0].title, /of 1 line changed/);
    const [edited] = fileNotes(file({ edited: true }));
    assert.equal(edited.word, "edited since");
    assert.match(edited.title, /a Reject leaves it as it is now/);
    assert.deepEqual(
      fileNotes(file({ endings: 3, edited: true })).map((n) => n.word),
      ["line endings", "edited since"],
    );
  }
  // the change slips file rows get the same notes as the pane
  {
    // a row of `ChangeData.files`: no `edited`, and no `endings` unless some ending changed
    const row: ChangeData["files"][number] = { file: "crlf.txt", added: 0, removed: 0, endings: 3 };
    assert.deepEqual(fileNotes(row), fileNotes(file({ endings: 3 })));
    assert.equal(fileNotes(row)[0].word, "line endings");
    assert.deepEqual(
      fileNotes({ file: "a.txt", added: 1, removed: 0 } as ChangeData["files"][number]),
      [],
    );
    assert.deepEqual(fileNotes({}), []);
  }
  // edges: no ending change is no note, a negative or fractional count is read as it is, a huge one is not cut
  assert.deepEqual(fileNotes(file({ endings: 0 })), []);
  assert.deepEqual(fileNotes(file({ endings: -2 })), []);
  assert.match(fileNotes(file({ endings: 1_000_000 }))[0].title, /of 1000000 lines changed/);
  assert.deepEqual(totals([file({ added: 0, removed: 0 })]), { added: 0, removed: 0 });
  assert.deepEqual(
    totals([file({ added: 1_000_000, removed: 0 }), file({ added: 1, removed: 7 })]),
    {
      added: 1_000_001,
      removed: 7,
    },
  );
  assert.equal(checkText({ name: "tests Việt", ok: true }), "tests Việt passed");
});

const file = (over: Partial<Change["files"][number]> = {}): Change["files"][number] => ({
  file: "a.txt",
  added: 0,
  removed: 0,
  endings: 0,
  edited: false,
  ...over,
});

test("test_the_row_that_leads_to_the_slip_needs_the_slip_to_be_there", () => {
  const asMsg = (kind: "change" | "tool" | "gate", chat: string): SlipMessage =>
    slip(kind, chat) as SlipMessage;
  assert.equal(changeSlip([], "web:1"), undefined); // the change waits, the slip has not reached the page
  assert.equal(changeSlip([asMsg("tool", "web:1"), asMsg("gate", "web:1")], "web:1"), undefined);
  assert.equal(changeSlip([asMsg("change", "web:2")], "web:1"), undefined);
  const mine = slip("change", "web:1");
  assert.equal(changeSlip([slip("change", "web:2"), slip("tool", "web:1"), mine], "web:1"), mine);
});

/** A loader over a `get` that the test answers by hand. */
function loader(ms = 500) {
  const asked: PromiseWithResolvers<number>[] = [];
  const shown: number[] = [];
  const failed: string[] = [];
  const l = new Loader<number>(
    () => {
      const r = Promise.withResolvers<number>();
      asked.push(r);
      return r.promise;
    },
    (v) => shown.push(v),
    (why) => failed.push(why),
    ms,
  );
  return { l, asked, shown, failed };
}
const settle = () => setImmediate();

test("test_a_loader_asks_once_per_burst_and_drops_late_replies_and_failures", async (t) => {
  // pokes inside 500 ms make one ask and one more when the time is up
  {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { l, asked } = loader();
    l.poke(); // the first goes at once
    assert.equal(asked.length, 1);
    for (let i = 0; i < 20; i++) l.poke(); // a burst of file writes
    assert.equal(asked.length, 1);
    t.mock.timers.tick(499);
    assert.equal(asked.length, 1);
    t.mock.timers.tick(1);
    assert.equal(asked.length, 2); // one ask for the whole burst
    t.mock.timers.tick(500);
    assert.equal(asked.length, 2); // nothing was poked since: no third
    l.poke(); // a quiet time later, at once again
    assert.equal(asked.length, 3);
    l.stop();
  }
  // a reply that comes after a newer ask was sent is dropped
  {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { l, asked, shown } = loader();
    l.poke();
    l.poke();
    t.mock.timers.tick(500); // the second ask goes while the first is still out
    assert.equal(asked.length, 2);
    asked[1].resolve(2); // the newer answer arrives first
    await settle();
    asked[0].resolve(1); // the older one is late: it must not replace the newer
    await settle();
    assert.deepEqual(shown, [2]);
    l.stop();
  }
  // a reply after stop is dropped and a failed ask leaves what is shown
  {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { l, asked, shown, failed } = loader();
    l.poke();
    asked[0].reject(new Error("The server did not answer.")); // the server did not answer
    await settle();
    assert.deepEqual(shown, []);
    assert.deepEqual(failed, ["The server did not answer."]); // the pane says why, in place of its loading line
    t.mock.timers.tick(500);
    l.poke();
    l.stop(); // the chat changed
    asked[1].resolve(7);
    await settle();
    assert.deepEqual(shown, []);
    l.poke();
    assert.equal(asked.length, 2); // a stopped loader asks nothing more
  }
  // a failure that comes late or after stop is not told and a later reply is shown
  {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { l, asked, shown, failed } = loader();
    l.poke();
    l.poke();
    t.mock.timers.tick(500); // the second ask goes while the first is still out
    asked[1].resolve(2);
    await settle();
    asked[0].reject(new Error("old failure")); // older than what is shown: dropped
    await settle();
    assert.deepEqual(failed, []);
    assert.deepEqual(shown, [2]);
    l.poke();
    t.mock.timers.tick(500);
    asked[2].reject(new Error("later failure"));
    await settle();
    assert.deepEqual(failed, ["later failure"]);
    l.poke();
    t.mock.timers.tick(500);
    asked[3].resolve(3); // the next change that comes is put: where the pane forgets the failure
    await settle();
    assert.deepEqual(shown, [2, 3]);
    l.poke();
    t.mock.timers.tick(500);
    l.stop(); // the ask is out when the chat changes
    asked[4].reject(new Error("after stop"));
    await settle();
    assert.deepEqual(failed, ["later failure"]);
  }
  // a failure that is no Error is told as text, and a longer cool-down holds a poke for as long
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const slow = loader(2000);
  slow.l.poke();
  slow.l.poke();
  t.mock.timers.tick(1999);
  assert.equal(slow.asked.length, 1);
  t.mock.timers.tick(1);
  assert.equal(slow.asked.length, 2);
  slow.asked[1].reject("plain text");
  await settle();
  assert.deepEqual(slow.failed, ["plain text"]);
  // a failure after a failure is told again, and an Error with no message tells nothing but is still told
  slow.l.poke();
  t.mock.timers.tick(2000);
  slow.asked[2].reject(new Error(""));
  await settle();
  assert.deepEqual(slow.failed, ["plain text", ""]);
  slow.l.stop();
  slow.l.stop(); // a second stop is harmless
});

test("test_a_note_on_a_line_follows_it_through_later_writes_and_is_sent_with_its_place_and_text", () => {
  const diff = (...lines: string[]) => numbered(diffLines(lines.join("\n")));
  const rows = diff(
    "--- a.js",
    "+++ a.js",
    "@@ -1,3 +1,3 @@",
    " one",
    "-two",
    "+2",
    " }",
    "@@ -9 +9,2 @@",
    " }",
    "+end",
  );
  // the numbers of the file now, or (a removed line) as it was; a hunk's head has none
  assert.deepEqual(
    rows.map((r) => (r.n ? spotOf(r) : r.t)),
    ["@@ -1,3 +1,3 @@", "now:1", "old:2", "now:2", "now:3", "@@ -9 +9,2 @@", "now:9", "now:10"],
  );
  const note = (at: number, text: string, f = "a.js"): LineNote => {
    const { side, n, t } = rows[at];
    return { id: text, file: f, side, n, at, quote: t.slice(1), text };
  };
  const notes = [note(6, "brace"), note(3, "two\nlines"), note(2, "why"), note(1, "b", "b.js")];
  // down the file as it is drawn (a removed line above the one that took its place), by the order of the files
  const order = (n: LineNote[], files = ["b.js", "a.js"]) => inOrder(n, files).map((x) => x.text);
  assert.deepEqual(order(notes), ["b", "why", "two\nlines", "brace"]);
  assert.deepEqual(order(notes, ["a.js"]), ["why", "two\nlines", "brace", "b"]); // a file no longer in the change: last
  assert.equal(
    lineNotesText(inOrder(notes, ["a.js", "b.js"])),
    [
      "My notes on the lines of your change:",
      "",
      "1. a.js, the removed line 2",
      "   > two",
      "   why",
      "",
      "2. a.js, line 2",
      "   > 2",
      "   two",
      "   lines",
      "",
      "3. a.js, line 9",
      "   > }",
      "   brace",
      "",
      "4. b.js, line 1",
      "   > one",
      "   b",
    ].join("\n"),
  );
  // two lines came in above: each note goes with its line, of two alike the nearer; the line written over keeps its words
  const later = diff(
    "@@ -1,3 +1,5 @@",
    "+a",
    "+b",
    " one",
    "-two",
    "+II",
    " }",
    "@@ -9 +11 @@",
    " }",
  );
  const moved = follow(notes, "a.js", later);
  assert.deepEqual(
    moved.map((n) => [n.text, n.gone ? "gone" : n.n]),
    [
      ["brace", 11],
      ["two\nlines", "gone"],
      ["why", 2],
      ["b", 1],
    ],
  );
  // and it stands on its line again when that comes back
  assert.equal(follow(moved, "a.js", rows)[1].gone, false);
  // an empty line has no text to quote, a long one is quoted in part
  const one = (quote: string) =>
    lineNotesText([{ ...notes[0], quote }])
      .split("\n")
      .slice(3);
  assert.deepEqual(one("  "), ["   brace"]);
  assert.equal(one("x".repeat(900))[0].length, 205);
});
