import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMessage } from "../../src/core/wire.ts";
import { mayChangeSummary } from "../../ui/src/table_refresh.ts";

const watched = { chat: "c1", file: "data/a.csv", root: "C:\\repo" };
const wrote = (file: string | undefined): ChannelMessage =>
  ({ type: "trace", channel: "c1", kind: "diff", input: { file } }) as ChannelMessage;

test("test_the_summary_is_counted_again_only_when_the_table_itself_or_an_unnamed_file_was_written", () => {
  assert.equal(mayChangeSummary(wrote("C:\\repo\\data\\a.csv"), watched), true);
  assert.equal(mayChangeSummary(wrote("C:\\repo\\data\\b.csv"), watched), false);
  assert.equal(mayChangeSummary(wrote(undefined), watched), true);
});

test("test_the_end_of_a_turn_counts_the_summary_again", () => {
  const turn = { type: "turn", channel: "c1" } as ChannelMessage;
  assert.equal(mayChangeSummary(turn, watched), true);
  assert.equal(mayChangeSummary({ ...turn, channel: "other" }, watched), false);
});
