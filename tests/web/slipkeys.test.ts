import assert from "node:assert/strict";
import { test } from "node:test";
import { canAnswer, claimAnswer, NO_SLIP, releaseAnswer, seeSlip } from "../../web/src/slipkeys.ts";

test("test_a_new_slip_in_front_starts_its_half_second_and_the_same_slip_does_not_restart_it", () => {
  const a = seeSlip(NO_SLIP, "web:a|tool:1", 1000);
  assert.deepEqual([a.id, a.at], ["web:a|tool:1", 1000]);
  assert.equal(seeSlip(a, "web:a|tool:1", 9000), a); // a re-render is not a new slip
  const b = seeSlip(a, "web:a|tool:2", 9000);
  assert.equal(b.at, 9000);
  assert.equal(seeSlip(b, "", 9500).id, ""); // none waits
});

test("test_one_key_answers_a_slip_until_the_server_refuses_it_and_none_answers_when_no_slip_waits", () => {
  const s = seeSlip(NO_SLIP, "x|tool:1", 0);
  assert.equal(canAnswer(NO_SLIP), false);
  assert.equal(canAnswer(s), true);
  const sent = claimAnswer(s);
  assert.equal(canAnswer(sent), false); // a second Ctrl+Enter waits for the server
  assert.equal(canAnswer(releaseAnswer(sent, "x|tool:1")), true); // refused: try again
  // a refusal for a slip that is not in front any more changes nothing
  assert.equal(releaseAnswer(sent, "other"), sent);
  // the next slip is free to be answered
  assert.equal(canAnswer(seeSlip(sent, "x|tool:2", 5)), true);
});
