import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMessage } from "../../src/core/wire.ts";
import { answersToChallenge, settledCards } from "../../ui/src/challenge.ts";

const said = (id: number, text: string, extra: object = {}): ChannelMessage => ({
  type: "trace",
  channel: "web:1",
  role: "software-engineer",
  kind: "text",
  text,
  id,
  ...extra,
});

const human = (id: number, told = false): ChannelMessage => ({
  type: "human",
  channel: "web:1",
  text: "q",
  told,
  id,
});

test("test_only_the_last_answer_of_a_turn_with_a_number_can_be_challenged", () => {
  const items: ChannelMessage[] = [
    human(1),
    said(2, "reading 3 files"),
    human(3, true),
    said(4, "it is 41%"),
    human(5),
    said(6, "7 rows so far"),
    said(7, "nothing to count"),
    human(8),
    said(9, "12 by the reviewer", { role: "method-review" }),
    said(10, "8 in a subagent", { parent: "c1" }),
    said(11, "thinking of 5", { input: { thinking: true } }),
    said(12, "done: 5"),
    { type: "notify", channel: "web:1", text: "dismissed", settles: "c-20", id: 13 },
  ];
  assert.deepEqual([...answersToChallenge(items)], [4, 12]);
  assert.deepEqual([...settledCards(items)], ["c-20"]);
});
