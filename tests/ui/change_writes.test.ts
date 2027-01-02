import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMessage } from "../../src/core/wire.ts";
import { NO_WRITES, writeCountOf, writesAfter } from "../../ui/src/change_writes.ts";

const written = (file: string | undefined): ChannelMessage => ({
  type: "trace",
  channel: "web:1",
  role: "developer",
  kind: "diff",
  text: "",
  input: file === undefined ? null : { file },
});

test("test_only_a_write_of_the_open_file_or_a_turn_changes_its_count", () => {
  const cases: [string, ChannelMessage, number][] = [
    ["the file itself, absolute", written("/repo/src/a.ts"), 1],
    ["the file itself, Windows", written("C:\\repo\\src\\a.ts"), 1],
    ["the file itself, relative", written("src/a.ts"), 1],
    ["another file", written("/repo/src/b.ts"), 0],
    ["a name that only ends alike", written("/repo/othersrc/a.ts"), 0],
    ["a write that names no file", written(undefined), 1],
    ["a turn", { type: "turn", channel: "web:1", running: true }, 1],
  ];
  for (const [name, message, expected] of cases)
    assert.equal(writeCountOf(writesAfter(NO_WRITES, message), "src/a.ts"), expected, name);
});
