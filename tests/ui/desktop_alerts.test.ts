import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type AlertEnv,
  alertsOn,
  type EndedTurns,
  newAlerts,
  type Seen,
  whyAlertsUnavailable,
} from "../../ui/src/desktop_alerts.ts";
import type { Ended } from "../../ui/src/dock.ts";
import type { BellRow } from "../../ui/src/feed.ts";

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

test("test_a_row_or_a_turn_end_is_alerted_once_and_the_first_look_only_remembers", () => {
  // the first look only remembers, and so does the second look at the same things
  const first = newAlerts([row("a")], { c1: end("done", 3) }, titles, null);
  assert.deepEqual(first.raise, []);
  assert.deepEqual(newAlerts([row("a")], { c1: end("done", 3) }, titles, first.seen).raise, []);
  assert.deepEqual(newAlerts([], {}, titles, null), {
    raise: [],
    seen: { rows: new Set(), turns: {} },
  });

  // a new row is alerted once, in the order the list gives, and the others stay quiet
  let seen: Seen = newAlerts([row("a")], {}, titles, null).seen;
  const fresh = newAlerts([row("a"), row("b", "Gate B"), row("c")], {}, titles, seen);
  assert.deepEqual(fresh.raise, [
    { tag: "b", head: "Gate B", body: "sub b", open: { kind: "slip", id: "b", chat: "c1" } },
    { tag: "c", head: "c", body: "sub c", open: { kind: "slip", id: "c", chat: "c1" } },
  ]);
  assert.deepEqual(newAlerts([row("a"), row("b"), row("c")], {}, titles, fresh.seen).raise, []);
  // a row that left and came back is new again
  seen = newAlerts([], {}, titles, seen).seen;
  assert.deepEqual(
    newAlerts([row("a")], {}, titles, seen).raise.map((a) => a.tag),
    ["a"],
  );

  // a turn end is alerted once per count, with the chat's title or else its id
  const s1 = newAlerts([], { c1: end("done", 1) }, titles, null).seen;
  const next: EndedTurns = { c1: end("done", 2), c2: end("failed", 1), c9: end("done", 1) };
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
    {
      tag: "turn:c9",
      head: "The developer is done",
      body: "c9",
      open: { kind: "chat", chat: "c9" },
    },
  ]);
  assert.deepEqual(newAlerts([], next, titles, r.seen).raise, []);
  // a count that did not grow (or went back down after a reload) raises nothing
  assert.deepEqual(newAlerts([], { c1: end("done", 1) }, titles, r.seen).raise, []);

  // no turn ended at all, and nothing else new: nothing is raised
  assert.deepEqual(newAlerts([], {}, titles, s1).raise, []);

  // a row and a turn end together: the rows first
  const both = newAlerts([row("z")], { c1: end("failed", 5) }, titles, s1);
  assert.deepEqual(
    both.raise.map((a) => a.tag),
    ["z", "turn:c1"],
  );

  // a stopped or unseen end raises nothing, and the next real end does
  const s2 = newAlerts([], {}, titles, null).seen;
  for (const how of ["stopped", "unseen"] as const) {
    const quiet = newAlerts([], { c1: end(how, 1) }, titles, s2);
    assert.deepEqual(quiet.raise, [], how);
    assert.deepEqual(
      newAlerts([], { c1: end("failed", 2) }, titles, quiet.seen).raise.map((a) => a.head),
      ["The turn failed"],
      how,
    );
  }
});

const env = (over: Partial<AlertEnv> = {}): AlertEnv => ({
  permission: "granted",
  secure: true,
  broke: false,
  ...over,
});

test("test_alerts_say_why_they_cannot_be_turned_on_and_read_on_only_when_granted", () => {
  assert.equal(whyAlertsUnavailable(env()), null);
  assert.equal(whyAlertsUnavailable(env({ permission: "default" })), null);
  assert.match(whyAlertsUnavailable(env({ permission: null })) ?? "", /no notifications/);
  assert.match(whyAlertsUnavailable(env({ secure: false })) ?? "", /https or localhost/);
  assert.match(whyAlertsUnavailable(env({ permission: "denied" })) ?? "", /Blocked/);
  assert.match(
    whyAlertsUnavailable(env({ broke: true })) ?? "",
    /cannot show notifications from a page/,
  );
  // when several things are wrong, the reason that cannot be fixed on the page comes first
  assert.match(
    whyAlertsUnavailable(env({ permission: null, secure: false, broke: true })) ?? "",
    /no notifications/,
  );
  assert.match(
    whyAlertsUnavailable(env({ secure: false, broke: true, permission: "denied" })) ?? "",
    /https/,
  );
  assert.match(
    whyAlertsUnavailable(env({ broke: true, permission: "denied" })) ?? "",
    /cannot show/,
  );

  assert.equal(alertsOn(true, env()), true);
  assert.equal(alertsOn(false, env()), false);
  assert.equal(alertsOn(true, env({ permission: "default" })), false);
  assert.equal(alertsOn(true, env({ permission: "denied" })), false);
  assert.equal(alertsOn(true, env({ permission: null })), false);
  assert.equal(alertsOn(true, env({ secure: false })), false);
  assert.equal(alertsOn(true, env({ broke: true })), false);
});
