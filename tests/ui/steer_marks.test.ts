import assert from "node:assert/strict";
import { test } from "node:test";
import { markBack, markRead, NO_MARKS, steerNote, unsteered } from "../../ui/src/steer_marks.ts";

const sent = (...ids: string[]): Set<string> => new Set(ids);

test("test_a_told_line_says_what_became_of_its_steer_from_the_marks_the_page_holds", () => {
  {
    const line = { told: true, client: "s1" };
    assert.equal(
      steerNote(line, NO_MARKS, sent("s1")),
      "waiting for the developer",
      "a steer is steered into the turn only after delivered and waits for the developer until then",
    );
    assert.equal(
      steerNote(line, markRead(NO_MARKS, "s1"), sent("s1")),
      "steered into the running turn",
    );
    assert.equal(
      steerNote(line, markRead(NO_MARKS, "other"), sent("s1")),
      "waiting for the developer",
    );
  }
  {
    const line = { told: true, client: "s1" };
    const back = markBack(NO_MARKS, ["s1"]);
    assert.equal(
      steerNote(line, back, sent("s1")),
      "taken back before the developer read it",
      "a steer that came back is not called steered even though the log says told",
    );
    assert.equal(steerNote(line, back, sent()), "taken back before the developer read it");
    assert.equal(markRead(back, "s1").s1, "back", "a late `delivered` does not undo it");
  }
  assert.equal(
    steerNote({ told: true, client: "s1" }, NO_MARKS, sent()),
    "sent while the developer worked",
    "a reload loses `delivered` and the page's steer cards: the lines carry a client id but nothing is waited for",
  );
  assert.equal(
    steerNote({ told: true, client: "s1" }, NO_MARKS, sent("s2")),
    "sent while the developer worked",
    "the page waits for s2 only: s1, an older steer of the same running turn, is not waiting",
  );
  assert.equal(
    steerNote({ told: true }, NO_MARKS, sent("s1")),
    "sent while the developer worked",
    "a line of a chat app or of /steer has no client id",
  );
  assert.equal(steerNote({ told: false, client: "s1" }, markRead(NO_MARKS, "s1"), sent()), null);
  assert.equal(steerNote({}, NO_MARKS, sent()), null);
  assert.equal(
    steerNote({ client: "s1" }, markRead(NO_MARKS, "s1"), sent("s1")),
    null,
    "edges: a line never told has no note whatever the marks say, a mark of an id nobody sent changes nothing",
  );
  assert.equal(
    steerNote({ told: true }, markBack(NO_MARKS, ["s1"]), sent()),
    "sent while the developer worked",
  );
  assert.equal(
    steerNote({ told: true, client: "s9" }, markRead(NO_MARKS, "s1"), sent("s1")),
    "sent while the developer worked",
  );
  assert.equal(
    steerNote({ told: true, client: "" }, NO_MARKS, sent("")),
    "waiting for the developer",
  );
});

test("test_marks_are_only_added_and_a_steer_the_server_did_not_tell_is_no_steer", () => {
  assert.equal(markBack(NO_MARKS, []), NO_MARKS);
  assert.equal(markRead(markRead(NO_MARKS, "a"), "a").a, "read");
  {
    const line = { type: "human", client: "s1", told: false };
    assert.equal(
      unsteered(line),
      "s1",
      "a steer the server did not tell is done at once and is no steer in the transcript; `Lobby.tell` refused it (the router runs, no turn, a paused follow-up's Steer now): it became a turn, no `delivered`",
    );
    assert.equal(
      unsteered({ type: "human", client: "s1" }),
      "s1",
      "the log leaves `told` out when false",
    );
    assert.equal(
      unsteered({ type: "human", client: "s1", told: true }),
      null,
      "`delivered` will come",
    );
    assert.equal(
      unsteered({ type: "human", told: false }),
      null,
      "no client id: no card of this page",
    );
    assert.equal(unsteered({ type: "trace", client: "s1" }), null);
    const marks = markRead(NO_MARKS, unsteered(line) as string);
    assert.equal(
      marks.s1,
      "read",
      "so the card drops (a read mark does it) and the line carries no steer label",
    );
    assert.equal(steerNote(line, marks, sent()), null);
    assert.equal(steerNote(line, NO_MARKS, sent("s1")), null);
  }
  assert.deepEqual(
    markBack(NO_MARKS, ["a", "a", "b"]),
    { a: "back", b: "back" },
    "edges: a message that is back stays back, a duplicate id is marked once, an empty client id is no steer",
  );
  assert.equal(markRead(markBack(NO_MARKS, ["a"]), "a").a, "back");
  assert.equal(
    markBack(markRead(NO_MARKS, "a"), ["a"]).a,
    "back",
    "a read card that comes back is back",
  );
  assert.equal(unsteered({ type: "human", client: "", told: false }), null);
  assert.equal(unsteered({ type: "human", client: "s1", told: undefined }), "s1");
});
