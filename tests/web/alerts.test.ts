import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type AlertEnv,
  alertsOn,
  type EndedTurns,
  newAlerts,
  noAlerts,
  type Seen,
} from "../../web/src/alerts.ts";
import type { Ended } from "../../web/src/dock.ts";
import type { BellRow } from "../../web/src/feed.ts";

const row = (key: string, head = key): BellRow => ({
  key,
  head,
  sub: `sub ${key}`,
  when: "now",
  fresh: true,
  open: { kind: "slip", id: key, chat: "c1" },
});
const end = (ended: Ended, n: number) => ({ ended, n });
const titles = { c1: "Fix login", c2: "Add search" };

test("test_the_first_look_only_remembers", () => {
  const r = newAlerts([row("a")], { c1: end("done", 3) }, titles, null);
  assert.deepEqual(r.raise, []);
  const again = newAlerts([row("a")], { c1: end("done", 3) }, titles, r.seen);
  assert.deepEqual(again.raise, []);
});

test("test_a_new_row_is_alerted_once", () => {
  let seen: Seen = newAlerts([row("a")], {}, titles, null).seen;
  const first = newAlerts([row("a"), row("b", "Gate B")], {}, titles, seen);
  assert.deepEqual(first.raise, [
    { tag: "b", head: "Gate B", body: "sub b", open: { kind: "slip", id: "b", chat: "c1" } },
  ]);
  seen = first.seen;
  assert.deepEqual(newAlerts([row("a"), row("b")], {}, titles, seen).raise, []);
});

test("test_a_row_that_left_and_came_back_is_new_again", () => {
  const s1 = newAlerts([row("a")], {}, titles, null).seen;
  const s2 = newAlerts([], {}, titles, s1).seen;
  assert.deepEqual(
    newAlerts([row("a")], {}, titles, s2).raise.map((a) => a.tag),
    ["a"],
  );
});

test("test_a_turn_end_is_alerted_once_per_count", () => {
  const ended: EndedTurns = { c1: end("done", 1) };
  const s1 = newAlerts([], ended, titles, null).seen;
  const next: EndedTurns = { c1: end("done", 2), c2: end("failed", 1) };
  const r = newAlerts([], next, titles, s1);
  assert.deepEqual(r.raise, [
    {
      tag: "turn:c1",
      head: "The developer is done",
      body: "Fix login",
      open: { kind: "chat", chat: "c1" },
    },
    {
      tag: "turn:c2",
      head: "The turn failed",
      body: "Add search",
      open: { kind: "chat", chat: "c2" },
    },
  ]);
  assert.deepEqual(newAlerts([], next, titles, r.seen).raise, []);
});

test("test_a_stopped_turn_raises_nothing", () => {
  const s1 = newAlerts([], {}, titles, null).seen;
  const r = newAlerts([], { c1: end("stopped", 1) }, titles, s1);
  assert.deepEqual(r.raise, []);
  assert.deepEqual(
    newAlerts([], { c1: end("done", 2) }, titles, r.seen).raise.map((a) => a.tag),
    ["turn:c1"],
  );
});

test("test_a_turn_that_ended_unseen_raises_nothing_and_the_next_end_does", () => {
  const s1 = newAlerts([], {}, titles, null).seen;
  const r = newAlerts([], { c1: end("unseen", 1) }, titles, s1);
  assert.deepEqual(r.raise, []);
  assert.deepEqual(
    newAlerts([], { c1: end("failed", 2) }, titles, r.seen).raise.map((a) => a.head),
    ["The turn failed"],
  );
});

const env = (over: Partial<AlertEnv> = {}): AlertEnv => ({
  permission: "granted",
  secure: true,
  broke: false,
  ...over,
});

test("test_alerts_say_why_they_cannot_be_turned_on", () => {
  assert.equal(noAlerts(env()), null);
  assert.equal(noAlerts(env({ permission: "default" })), null);
  assert.match(noAlerts(env({ permission: null })) ?? "", /no notifications/);
  assert.match(noAlerts(env({ secure: false })) ?? "", /https or localhost/);
  assert.match(noAlerts(env({ permission: "denied" })) ?? "", /Blocked/);
  assert.match(noAlerts(env({ broke: true })) ?? "", /cannot show notifications from a page/);
});

test("test_alerts_read_on_only_when_the_permission_is_granted", () => {
  assert.equal(alertsOn(true, env()), true);
  assert.equal(alertsOn(false, env()), false);
  assert.equal(alertsOn(true, env({ permission: "default" })), false);
  assert.equal(alertsOn(true, env({ permission: "denied" })), false);
  assert.equal(alertsOn(true, env({ broke: true })), false);
});
