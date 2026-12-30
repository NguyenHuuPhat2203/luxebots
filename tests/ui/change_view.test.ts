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
  assert.equal(touches(decision("change"), "web:1"), true, "approved, rejected or withdrawn");
  assert.equal(touches(slip("tool"), "web:1"), false);
  assert.equal(touches(slip("gate"), "web:1"), false);
  assert.equal(touches(decision("tool"), "web:1"), false);
  assert.equal(touches(slip("change", "web:2"), "web:1"), false, "another chat's change");
  assert.equal(touches(trace("diff"), "web:1"), true, "an Edit or Write result");
  for (const kind of ["tool_result", "tool_use", "text", "delta"] as const) {
    assert.equal(touches(trace(kind), "web:1"), false, kind);
  }
  assert.equal(touches(trace("diff", "web:2"), "web:1"), false);
  assert.equal(touches({ type: "notify", channel: "web:1", text: "hi" }, "web:1"), false);
  assert.equal(touches({ type: "human", channel: "web:1", text: "hi" }, "web:1"), false);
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
  for (const other of others) assert.equal(touches(other, "web:1"), false, other.type);
  assert.equal(
    touches({ type: "turn", channel: "", running: true }, ""),
    true,
    "the chat with no name",
  );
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
  function aFileRowSaysWhatItsCountsLeaveOut(): void {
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
  aFileRowSaysWhatItsCountsLeaveOut();
  function theChangeSlipsFileRowsGetTheSameNotesAsThePane(): void {
    const row: ChangeData["files"][number] = { file: "crlf.txt", added: 0, removed: 0, endings: 3 };
    assert.deepEqual(
      fileNotes(row),
      fileNotes(file({ endings: 3 })),
      "a row of `ChangeData.files`: no `edited`, and no `endings` unless some ending changed",
    );
    assert.equal(fileNotes(row)[0].word, "line endings");
    assert.deepEqual(
      fileNotes({ file: "a.txt", added: 1, removed: 0 } as ChangeData["files"][number]),
      [],
    );
    assert.deepEqual(fileNotes({}), []);
  }
  theChangeSlipsFileRowsGetTheSameNotesAsThePane();
  assert.deepEqual(
    fileNotes(file({ endings: 0 })),
    [],
    "edges: no ending change is no note, a negative or fractional count is read as it is, a huge one is not cut",
  );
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
  const asSlip = (kind: "change" | "tool" | "gate", chat: string): SlipMessage =>
    slip(kind, chat) as SlipMessage;
  assert.equal(
    changeSlip([], "web:1"),
    undefined,
    "the change waits, the slip has not reached the page",
  );
  assert.equal(changeSlip([asSlip("tool", "web:1"), asSlip("gate", "web:1")], "web:1"), undefined);
  assert.equal(changeSlip([asSlip("change", "web:2")], "web:1"), undefined);
  const mine = slip("change", "web:1");
  assert.equal(changeSlip([slip("change", "web:2"), slip("tool", "web:1"), mine], "web:1"), mine);
});

type HandAnsweredLoader = {
  loader: Loader<number>;
  asked: PromiseWithResolvers<number>[];
  shown: number[];
  failed: string[];
};

function handAnsweredLoader(coolDownMs = 500): HandAnsweredLoader {
  const asked: PromiseWithResolvers<number>[] = [];
  const shown: number[] = [];
  const failed: string[] = [];
  const loader = new Loader<number>(
    () => {
      const reply = Promise.withResolvers<number>();
      asked.push(reply);
      return reply.promise;
    },
    (value) => shown.push(value),
    (why) => failed.push(why),
    coolDownMs,
  );
  return { loader, asked, shown, failed };
}
const settle = (): Promise<void> => setImmediate();

test("test_a_loader_asks_once_per_burst_and_drops_late_replies_and_failures", async (context) => {
  function pokesInside500MsMakeOneAskAndOneMoreWhenTheTimeIsUp(): void {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    context.mock.timers.reset();
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const { loader, asked } = handAnsweredLoader();
    loader.poke();
    assert.equal(asked.length, 1, "the first poke asks at once");
    for (let i = 0; i < 20; i++) loader.poke();
    assert.equal(asked.length, 1);
    context.mock.timers.tick(499);
    assert.equal(asked.length, 1);
    context.mock.timers.tick(1);
    assert.equal(asked.length, 2, "one ask for the whole burst");
    context.mock.timers.tick(500);
    assert.equal(asked.length, 2, "nothing was poked since: no third");
    loader.poke();
    assert.equal(asked.length, 3, "a quiet time later a poke asks at once again");
    loader.stop();
  }
  pokesInside500MsMakeOneAskAndOneMoreWhenTheTimeIsUp();
  async function aReplyThatComesAfterANewerAskWasSentIsDropped(): Promise<void> {
    context.mock.timers.reset();
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const { loader, asked, shown } = handAnsweredLoader();
    loader.poke();
    loader.poke();
    context.mock.timers.tick(500);
    assert.equal(asked.length, 2);
    asked[1].resolve(2);
    await settle();
    asked[0].resolve(1);
    await settle();
    assert.deepEqual(shown, [2], "the older reply came late and must not replace the newer");
    loader.stop();
  }
  await aReplyThatComesAfterANewerAskWasSentIsDropped();
  async function aReplyAfterStopIsDroppedAndAFailedAskLeavesWhatIsShown(): Promise<void> {
    context.mock.timers.reset();
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const { loader, asked, shown, failed } = handAnsweredLoader();
    loader.poke();
    asked[0].reject(new Error("The server did not answer."));
    await settle();
    assert.deepEqual(shown, []);
    assert.deepEqual(
      failed,
      ["The server did not answer."],
      "the pane says why, in place of its loading line",
    );
    context.mock.timers.tick(500);
    loader.poke();
    loader.stop();
    asked[1].resolve(7);
    await settle();
    assert.deepEqual(shown, []);
    loader.poke();
    assert.equal(asked.length, 2, "a stopped loader asks nothing more");
  }
  await aReplyAfterStopIsDroppedAndAFailedAskLeavesWhatIsShown();
  async function aFailureThatComesLateOrAfterStopIsNotToldAndALaterReplyIsShown(): Promise<void> {
    context.mock.timers.reset();
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const { loader, asked, shown, failed } = handAnsweredLoader();
    loader.poke();
    loader.poke();
    context.mock.timers.tick(500);
    asked[1].resolve(2);
    await settle();
    asked[0].reject(new Error("old failure"));
    await settle();
    assert.deepEqual(failed, [], "a failure older than what is shown is dropped");
    assert.deepEqual(shown, [2]);
    loader.poke();
    context.mock.timers.tick(500);
    asked[2].reject(new Error("later failure"));
    await settle();
    assert.deepEqual(failed, ["later failure"]);
    loader.poke();
    context.mock.timers.tick(500);
    asked[3].resolve(3);
    await settle();
    assert.deepEqual(
      shown,
      [2, 3],
      "the next reply is put after a failure, which is where the pane forgets it",
    );
    loader.poke();
    context.mock.timers.tick(500);
    loader.stop();
    asked[4].reject(new Error("after stop"));
    await settle();
    assert.deepEqual(
      failed,
      ["later failure"],
      "an ask that is out when the loader stops tells nothing, and a second stop is harmless",
    );
  }
  await aFailureThatComesLateOrAfterStopIsNotToldAndALaterReplyIsShown();
  context.mock.timers.reset();
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const slow = handAnsweredLoader(2000);
  slow.loader.poke();
  slow.loader.poke();
  context.mock.timers.tick(1999);
  assert.equal(
    slow.asked.length,
    1,
    "a failure that is no Error is told as text, and a longer cool-down holds a poke for as long",
  );
  context.mock.timers.tick(1);
  assert.equal(slow.asked.length, 2);
  slow.asked[1].reject("plain text");
  await settle();
  assert.deepEqual(slow.failed, ["plain text"]);
  slow.loader.poke();
  context.mock.timers.tick(2000);
  slow.asked[2].reject(new Error(""));
  await settle();
  assert.deepEqual(
    slow.failed,
    ["plain text", ""],
    "a failure after a failure is told again, and an Error with no message tells nothing but is still told",
  );
  slow.loader.stop();
  slow.loader.stop();
});

test("test_a_note_on_a_line_follows_it_through_later_writes_and_is_sent_with_its_place_and_text", () => {
  const diff = (...lines: string[]): ReturnType<typeof numbered> =>
    numbered(diffLines(lines.join("\n")));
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
  assert.deepEqual(
    rows.map((r) => (r.lineNumber ? spotOf(r) : r.text)),
    ["@@ -1,3 +1,3 @@", "now:1", "old:2", "now:2", "now:3", "@@ -9 +9,2 @@", "now:9", "now:10"],
    "the numbers of the file now, or (a removed line) as it was; a hunk's head has none",
  );
  const note = (rowIndex: number, text: string, fileName = "a.js"): LineNote => {
    const { side, lineNumber, text: lineText } = rows[rowIndex];
    return {
      id: text,
      file: fileName,
      side,
      lineNumber,
      rowIndex,
      quote: lineText.slice(1),
      text,
    };
  };
  const notes = [note(6, "brace"), note(3, "two\nlines"), note(2, "why"), note(1, "b", "b.js")];
  const order = (unordered: LineNote[], files = ["b.js", "a.js"]): string[] =>
    inOrder(unordered, files).map((x) => x.text);
  assert.deepEqual(
    order(notes),
    ["b", "why", "two\nlines", "brace"],
    "down the file as it is drawn (a removed line above the one that took its place), by the order of the files",
  );
  assert.deepEqual(
    order(notes, ["a.js"]),
    ["why", "two\nlines", "brace", "b"],
    "a file no longer in the change: last",
  );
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
    moved.map((n) => [n.text, n.gone ? "gone" : n.lineNumber]),
    [
      ["brace", 11],
      ["two\nlines", "gone"],
      ["why", 2],
      ["b", 1],
    ],
    "two lines came in above: each note goes with its line, of two alike the nearer; the line written over keeps its words",
  );
  assert.equal(
    follow(moved, "a.js", rows)[1].gone,
    false,
    "and it stands on its line again when that comes back",
  );
  const one = (quote: string): string[] =>
    lineNotesText([{ ...notes[0], quote }])
      .split("\n")
      .slice(3);
  assert.deepEqual(
    one("  "),
    ["   brace"],
    "an empty line has no text to quote, a long one is quoted in part",
  );
  assert.equal(one("x".repeat(900))[0].length, 205);
});
