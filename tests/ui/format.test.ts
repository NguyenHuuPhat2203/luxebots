import assert from "node:assert/strict";
import { test } from "node:test";
import { humanName, quotaLeft } from "../../ui/src/format.ts";
import { initials, tints } from "../../ui/src/project_tile.ts";

test("test_the_human_their_quota_and_a_projects_tile_are_named_in_few_words", () => {
  assert.equal(humanName("", "phat@example.com"), "Phat");
  assert.equal(humanName("", "đạt.nguyen92@example.com"), "Đạt");
  assert.equal(
    humanName("alice", "x@example.com"),
    "alice",
    "a company server's user, as they are named there",
  );
  assert.deepEqual([humanName("", ""), humanName("", "42@example.com")], ["", ""]);
  const left = (type: string | null, utilization: number | null): string =>
    quotaLeft({ status: "allowed", type, utilization });
  assert.equal(left("five_hour", 0.38), "62% of the session left");
  assert.equal(left("seven_day_opus", 1.2), "0% of the week left");
  assert.equal(left(null, 0.5), "50% of the quota left");
  assert.deepEqual([left("five_hour", null), quotaLeft(null)], ["", ""]);
  const reset = new Date(2026, 0, 1, 9, 5).getTime() / 1000;
  assert.equal(quotaLeft({ status: "rejected", resetsAt: reset }), "Limit reached, back at 9:05");
  assert.equal(quotaLeft({ status: "rejected" }), "Limit reached");
  const TILES = {
    "D:\\code\\shop-web": "SW",
    "/home/x/myBlog": "MB",
    "/x/luxebots": "LU",
    "/x/đơn hàng": "ĐH",
    "": "?",
  };
  for (const [repo, want] of Object.entries(TILES)) assert.equal(initials(repo), want, repo);
  const repos = Array.from({ length: 7 }, (_, i) => `/repo/${i}`);
  const colours = tints(repos);
  assert.equal(new Set(colours.values()).size, 7, "no two alike while there are hues left");
  assert.deepEqual(
    tints(repos.toReversed()).get("/repo/3"),
    colours.get("/repo/3"),
    "whatever the order",
  );
  assert.equal(tints([...repos, "/repo/7"]).size, 8, "more projects than hues: some share one");
});
