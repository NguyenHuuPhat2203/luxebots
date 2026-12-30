import assert from "node:assert/strict";
import { test } from "node:test";
import type { AskedThread } from "../../ui/src/pdf_spots.ts";
import { pageTops, pageWindow, pinsByPage } from "../../ui/src/pdf_spots.ts";
import { RecentMap } from "../../ui/src/recent_map.ts";

const askedOn = (page: number, state: "works" | "done"): AskedThread => ({
  spot: {
    thread: `thread ${page}`,
    file: "paper.pdf",
    page,
    box: [0, 0, 1, 1],
    label: "Figure",
    quote: "",
  },
  asked: [{ id: "question", ask: "what", answer: "", state, note: "" }],
  marks: [{ page, box: { x: 1, y: 2, width: 3, height: 4 } }],
});

test("test_a_page_keeps_the_same_pin_array_until_one_of_its_pins_changes", () => {
  const first = pinsByPage([askedOn(1, "works"), askedOn(2, "works")], new Map());
  const second = pinsByPage([askedOn(1, "works"), askedOn(2, "done")], first);
  assert.equal(second.get(1), first.get(1), "the untouched page");
  assert.notEqual(second.get(2), first.get(2), "the page whose question was answered");
  assert.equal(second.get(2)?.[0]?.works, false);
});

test("test_the_shown_pages_change_only_when_a_page_enters_or_leaves_the_view", () => {
  const tops = pageTops(
    Array.from({ length: 5 }, () => ({ width: 100, height: 200 })),
    1,
  );
  assert.deepEqual(pageWindow(tops, 0, 100), { page: 0, first: 0, last: 0 }, "at the top");
  assert.deepEqual(pageWindow(tops, 10, 100), pageWindow(tops, 0, 100), "a small scroll");
  assert.deepEqual(pageWindow(tops, 450, 100), { page: 2, first: 1, last: 2 }, "two pages down");
});

test("test_a_full_recent_map_forgets_the_entry_set_longest_ago", () => {
  const recent = new RecentMap<number>(2);
  recent.set("one", 1);
  recent.set("two", 2);
  recent.set("one", 10);
  recent.set("three", 3);
  assert.deepEqual([recent.get("one"), recent.get("two"), recent.get("three")], [10, undefined, 3]);
});
