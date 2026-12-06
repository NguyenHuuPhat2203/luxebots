import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { ChangeData, ChannelMsg, SlipKind, SlipMsg } from "../../src/core/wire.ts";
import {
  type Change,
  changeSlip,
  fileNotes,
  Loader,
  totals,
  touches,
} from "../../web/src/changes.ts";
import { checkText } from "../../web/src/fmt.ts";

const trace = (
  kind: "diff" | "tool_result" | "tool_use" | "text" | "delta",
  chat = "web:1",
): ChannelMsg => ({
  type: "trace",
  channel: chat,
  role: "developer",
  kind,
  text: "",
});
const slip = (kind: SlipKind, chat = "web:1"): SlipMsg =>
  kind === "gate"
    ? { type: "ask", kind, key: "gate:1", channel: chat, gate: "plan", text: "", task_id: null }
    : { type: "ask", kind, key: `${kind}:1`, channel: chat, gate: null, text: "", task_id: null };
const decision = (kind: SlipKind, chat = "web:1"): ChannelMsg => ({
  type: "decision",
  kind,
  key: `${kind}:1`,
  channel: chat,
  gate: kind === "gate" ? "plan" : null,
  task_id: null,
  approved: true,
});

test("test_the_change_is_asked_again_when_its_turn_starts_or_ends", () => {
  assert.equal(touches({ type: "turn", channel: "web:1", running: true }, "web:1"), true);
  assert.equal(
    touches({ type: "turn", channel: "web:1", running: false, ended: "done" }, "web:1"),
    true,
  );
  assert.equal(touches({ type: "turn", channel: "web:2", running: true }, "web:1"), false);
});

test("test_the_change_is_asked_again_when_its_slip_comes_or_goes_and_not_for_other_slips", () => {
  assert.equal(touches(slip("change"), "web:1"), true);
  assert.equal(touches(decision("change"), "web:1"), true); // approved, rejected or withdrawn
  assert.equal(touches(slip("tool"), "web:1"), false);
  assert.equal(touches(slip("gate"), "web:1"), false);
  assert.equal(touches(decision("tool"), "web:1"), false);
  assert.equal(touches(slip("change", "web:2"), "web:1"), false); // another chat's change
});

test("test_the_change_is_asked_again_after_a_tool_wrote_a_file_and_not_for_other_lines", () => {
  assert.equal(touches(trace("diff"), "web:1"), true); // an Edit or Write result
  for (const kind of ["tool_result", "tool_use", "text", "delta"] as const) {
    assert.equal(touches(trace(kind), "web:1"), false, kind);
  }
  assert.equal(touches(trace("diff", "web:2"), "web:1"), false);
  assert.equal(touches({ type: "notify", channel: "web:1", text: "hi" }, "web:1"), false);
  assert.equal(touches({ type: "human", channel: "web:1", text: "hi" }, "web:1"), false);
});

test("test_totals_and_check_lines_read_off_the_change", () => {
  assert.deepEqual(totals([]), { added: 0, removed: 0 });
  assert.deepEqual(
    totals([file({ file: "a", added: 3, removed: 1 }), file({ file: "b", added: 2, removed: 0 })]),
    { added: 5, removed: 1 },
  );
  assert.equal(checkText({ name: "tests", ok: true }), "tests passed");
  assert.equal(checkText({ name: "lint", ok: false }), "lint failed");
  assert.equal(checkText({ name: "build", ok: null }), "build not run");
});

const file = (over: Partial<Change["files"][number]> = {}): Change["files"][number] => ({
  file: "a.txt",
  added: 0,
  removed: 0,
  endings: 0,
  edited: false,
  ...over,
});

test("test_a_file_row_says_what_its_counts_leave_out", () => {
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
});

test("test_the_change_slips_file_rows_get_the_same_notes_as_the_pane", () => {
  // a row of `ChangeData.files`: no `edited`, and no `endings` unless some ending changed
  const row: ChangeData["files"][number] = { file: "crlf.txt", added: 0, removed: 0, endings: 3 };
  assert.deepEqual(fileNotes(row), fileNotes(file({ endings: 3 })));
  assert.equal(fileNotes(row)[0].word, "line endings");
  assert.deepEqual(
    fileNotes({ file: "a.txt", added: 1, removed: 0 } as ChangeData["files"][number]),
    [],
  );
  assert.deepEqual(fileNotes({}), []);
});

test("test_the_row_that_leads_to_the_slip_needs_the_slip_to_be_there", () => {
  const asMsg = (kind: "change" | "tool" | "gate", chat: string): SlipMsg =>
    slip(kind, chat) as SlipMsg;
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

test("test_pokes_inside_500_ms_make_one_ask_and_one_more_when_the_time_is_up", async (t) => {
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
});

test("test_a_reply_that_comes_after_a_newer_ask_was_sent_is_dropped", async (t) => {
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
});

test("test_a_reply_after_stop_is_dropped_and_a_failed_ask_leaves_what_is_shown", async (t) => {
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
});

test("test_a_failure_that_comes_late_or_after_stop_is_not_told_and_a_later_reply_is_shown", async (t) => {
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
});
