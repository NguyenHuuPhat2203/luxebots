import assert from "node:assert/strict";
import { test } from "node:test";
import { formatHash, type MobileRoute, parseHash } from "../../mobile/src/nav.ts";

test("test_hash_routes_round_trip_windows_vietnamese_and_special_paths", () => {
  const routes: readonly [string, MobileRoute, string][] = [
    ["fleet", { kind: "fleet" }, "#/"],
    [
      "windows path with spaces and Vietnamese",
      { kind: "project", machineId: "m1", repo: "C:\\Users\\Nguyễn\\My Project" },
      "#/m/m1/p/C%3A%5CUsers%5CNguy%E1%BB%85n%5CMy%20Project",
    ],
    [
      "posix path",
      { kind: "project", machineId: "work-pc", repo: "/home/user/shop-web" },
      "#/m/work-pc/p/%2Fhome%2Fuser%2Fshop-web",
    ],
    [
      "default empty chat on windows Vietnamese path",
      { kind: "chat", machineId: "m1", repo: "C:\\Users\\Nguyễn\\My Project", chat: "" },
      "#/m/m1/p/C%3A%5CUsers%5CNguy%E1%BB%85n%5CMy%20Project/c/",
    ],
    [
      "named web chat",
      { kind: "chat", machineId: "m1", repo: "/home/user/shop-web", chat: "web:00ab12cd" },
      "#/m/m1/p/%2Fhome%2Fuser%2Fshop-web/c/web%3A00ab12cd",
    ],
    ["dispatch without target", { kind: "dispatch", machineId: null, repo: null }, "#/new"],
    [
      "dispatch with windows Vietnamese target",
      { kind: "dispatch", machineId: "m1", repo: "C:\\Users\\Nguyễn\\My Project" },
      "#/new?m=m1&p=C%3A%5CUsers%5CNguy%E1%BB%85n%5CMy+Project",
    ],
    [
      "reserved phase 2 pairing route",
      { kind: "pair_reserved", payload: "abc123" },
      "#pair=abc123",
    ],
  ];

  for (const [label, route, expectedHash] of routes) {
    const formatted = formatHash(route);
    assert.equal(formatted, expectedHash, `format: ${label}`);
    assert.deepEqual(parseHash(formatted), route, `round-trip: ${label}`);
  }

  // Fallback and edge cases for parseHash
  const fallbacks: readonly [string, string][] = [
    ["empty string", ""],
    ["bare hash", "#"],
    ["root slash", "#/"],
    ["without leading hash", "/"],
    ["unknown route", "#/unknown/path"],
    ["missing machine id", "#/m//p/repo"],
    ["missing repo", "#/m/m1/p/"],
    ["extra trailing segments on project", "#/m/m1/p/repo/extra"],
    ["extra trailing segments on chat", "#/m/m1/p/repo/c/chat1/extra"],
    ["malformed percent encoding", "#/m/m1/p/%E0%A4%A"],
  ];
  for (const [label, raw] of fallbacks) {
    assert.deepEqual(parseHash(raw), { kind: "fleet" }, `fallback: ${label}`);
  }

  // Pair link also parses without leading #
  assert.deepEqual(parseHash("pair=xyz_789"), { kind: "pair_reserved", payload: "xyz_789" });
  // Dispatch with %20 instead of + also parses cleanly
  assert.deepEqual(parseHash("#/new?m=m1&p=C%3A%5CUsers%5CNguy%E1%BB%85n%5CMy%20Project"), {
    kind: "dispatch",
    machineId: "m1",
    repo: "C:\\Users\\Nguyễn\\My Project",
  });
});
