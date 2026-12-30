import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canAnswer,
  claimAnswer,
  NO_KEY_GUARD,
  releaseAnswer,
  seeSlip,
} from "../../ui/src/slip_key_guard.ts";

test("test_a_slip_arms_its_half_second_and_one_key_answers_it_until_the_server_refuses", () => {
  {
    const first = seeSlip(NO_KEY_GUARD, "web:a|tool:1", 1000);
    assert.deepEqual(
      [first.id, first.since],
      ["web:a|tool:1", 1000],
      "a new slip in front starts its half second and the same slip does not restart it",
    );
    assert.equal(seeSlip(first, "web:a|tool:1", 9000), first, "a re-render is not a new slip");
    const second = seeSlip(first, "web:a|tool:2", 9000);
    assert.equal(second.since, 9000);
    assert.equal(seeSlip(second, "", 9500).id, "", "none waits");
  }
  {
    const seen = seeSlip(NO_KEY_GUARD, "x|tool:1", 0);
    assert.equal(
      canAnswer(NO_KEY_GUARD),
      false,
      "one key answers a slip until the server refuses it and none answers when no slip waits",
    );
    assert.equal(canAnswer(seen), true);
    const sent = claimAnswer(seen);
    assert.equal(canAnswer(sent), false, "a second Ctrl+Enter waits for the server");
    assert.equal(canAnswer(releaseAnswer(sent, "x|tool:1")), true, "refused: try again");
    assert.equal(
      releaseAnswer(sent, "other"),
      sent,
      "a refusal for a slip that is not in front any more changes nothing",
    );
    assert.equal(
      canAnswer(seeSlip(sent, "x|tool:2", 5)),
      true,
      "the next slip is free to be answered",
    );
  }
  assert.equal(
    canAnswer(claimAnswer(NO_KEY_GUARD)),
    false,
    "edges: a claim with no slip, a claim kept when the next slip comes, a refusal for the empty id",
  );
  const claimed = claimAnswer(seeSlip(NO_KEY_GUARD, "x|tool:1", 0));
  assert.equal(seeSlip(claimed, "x|tool:1", 99), claimed, "the same slip again: nothing restarts");
  assert.deepEqual(
    releaseAnswer(NO_KEY_GUARD, ""),
    NO_KEY_GUARD,
    "nothing was answered, nothing to give back",
  );
  assert.equal(releaseAnswer(claimed, "").keyed, "x|tool:1");
  assert.equal(seeSlip(claimed, "", 7).since, 7, "the slip left: the next one starts fresh");
});
