import assert from "node:assert/strict";
import { test } from "node:test";
import { pieces } from "../src/compat.ts";
import { LIMIT } from "../src/telegram.ts";

test("test_pieces_never_split_an_emoji_at_telegrams_cut", () => {
  const text = `${"a".repeat(LIMIT - 1)}\u{1F600}tail`;
  const parts = pieces(text, LIMIT);
  assert.equal(parts.join(""), text);
  assert.ok(parts.every((x) => x.length <= LIMIT && !/[\ud800-\udbff]$/.test(x)));
});
