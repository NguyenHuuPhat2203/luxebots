import assert from "node:assert/strict";
import { test } from "node:test";
import { markBack, markRead, NO_MARKS, steerNote } from "../web/src/steer.ts";

const sent = (...ids: string[]) => new Set(ids);

test("test_a_steer_is_steered_into_the_turn_only_after_delivered_and_waits_for_the_developer_until_then", () => {
  const line = { told: true, client: "s1" };
  assert.equal(steerNote(line, NO_MARKS, sent("s1")), "waiting for the developer");
  assert.equal(
    steerNote(line, markRead(NO_MARKS, "s1"), sent("s1")),
    "steered into the running turn",
  );
  assert.equal(
    steerNote(line, markRead(NO_MARKS, "other"), sent("s1")),
    "waiting for the developer",
  );
});

test("test_a_steer_that_came_back_is_not_called_steered_even_though_the_log_says_told", () => {
  const line = { told: true, client: "s1" };
  const back = markBack(NO_MARKS, ["s1"]);
  assert.equal(steerNote(line, back, sent("s1")), "taken back before the developer read it");
  assert.equal(steerNote(line, back, sent()), "taken back before the developer read it");
  assert.equal(markRead(back, "s1").s1, "back"); // a late `delivered` does not undo it
});

test("test_a_told_line_the_page_has_no_signal_for_says_only_that_it_was_sent_while_the_developer_worked", () => {
  // a reload loses `delivered` and the page's steer cards: the lines carry a client id but nothing is waited for
  assert.equal(
    steerNote({ told: true, client: "s1" }, NO_MARKS, sent()),
    "sent while the developer worked",
  );
  // the page waits for s2 only: s1, an older steer of the same running turn, is not waiting
  assert.equal(
    steerNote({ told: true, client: "s1" }, NO_MARKS, sent("s2")),
    "sent while the developer worked",
  );
  // a line of a chat app or of /steer has no client id
  assert.equal(steerNote({ told: true }, NO_MARKS, sent("s1")), "sent while the developer worked");
  assert.equal(steerNote({ told: false, client: "s1" }, markRead(NO_MARKS, "s1"), sent()), null);
  assert.equal(steerNote({}, NO_MARKS, sent()), null);
});

test("test_marking_nothing_back_changes_nothing", () => {
  assert.equal(markBack(NO_MARKS, []), NO_MARKS);
  assert.equal(markRead(markRead(NO_MARKS, "a"), "a").a, "read");
});
