import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { LOCAL_USER, Users } from "../src/core/users.ts";
import { temporaryFolder } from "./support/helpers.ts";

test("test_users_are_kept_as_hashes_read_back_by_key_and_listed_removed_and_named_safely", () => {
  const dir = temporaryFolder();
  const file = path.join(dir, "users.json");
  const users = new Users(file);
  assert.deepEqual(users.all(), [], "no file yet");
  assert.equal(users.userOfKey("hc_nothing"), null);
  assert.equal(users.remove("ann"), false, "nothing to remove, and no failure");

  const key = users.add("ann", { admin: true });
  assert.match(key, /^hc_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(readdirSync(dir), ["users.json"], "a write leaves no temp file");
  assert.ok(!readFileSync(file, "utf-8").includes(key), "the key is never kept in the clear");
  assert.deepEqual(
    new Users(file).userOfKey(key),
    { name: "ann", admin: true },
    "another object, the same file",
  );
  assert.equal(users.userOfKey("hc_nope"), null);
  assert.equal(users.userOfKey(""), null);
  assert.equal(users.userOfKey(`${key} `), null, "the whole key, nothing around it");
  assert.equal(users.userOfKey(key.slice(0, -1)), null);

  const bobKey = users.add("bob");
  assert.deepEqual(users.userOfKey(bobKey), { name: "bob", admin: false });
  assert.notEqual(bobKey, key);
  const fresh = users.add("bob", { admin: true });
  assert.equal(users.userOfKey(bobKey), null);
  assert.deepEqual(users.userOfKey(fresh), { name: "bob", admin: true });

  for (const name of ["z", "a.b", "0x", "ok"]) users.add(name);
  assert.deepEqual(
    users.all().map((u) => u.name),
    ["0x", "a.b", "ann", "bob", "ok", "z"],
  );
  assert.deepEqual(LOCAL_USER, { name: "", admin: true });

  for (const bad of [
    "Bad Name",
    "",
    "UPPER",
    "-lead",
    ".lead",
    "_lead",
    "a/b",
    "a\\b",
    "a".repeat(33),
    "tiếng",
    "a b",
  ]) {
    assert.throws(() => users.add(bad), /lowercase letters/, JSON.stringify(bad));
  }
  assert.doesNotThrow(() => users.add("a".repeat(32)));
  assert.doesNotThrow(() => users.add("a-b_c.d9"));

  const otherProcess = new Users(file);
  const carolKey = otherProcess.add("carol");
  assert.deepEqual(
    users.userOfKey(carolKey),
    { name: "carol", admin: false },
    "a change on disk is seen",
  );
  otherProcess.remove("carol");
  assert.equal(users.userOfKey(carolKey), null, "a removal on disk is seen");

  assert.ok(users.remove("ann"));
  assert.ok(!users.remove("ann"));
  assert.equal(users.userOfKey(key), null);
  assert.equal(users.remove("constructor"), false, "an Object.prototype name is no user");
  assert.ok(users.all().every((u) => u.name !== "ann"));
});

test("test_a_name_that_would_open_another_folder_is_refused", () => {
  const dir = temporaryFolder();
  const users = new Users(path.join(dir, "users.json"));
  for (const name of ["bob.", "con", "nul.txt", "com1", "lpt9", "aux", "prn"]) {
    assert.throws(() => users.add(name), /Windows/, name);
  }
  assert.doesNotThrow(() => users.add("console"));
  users.add("bob");
  mkdirSync(path.join(dir, "users", "bob"), { recursive: true });
  assert.doesNotThrow(() => users.add("bob"), "a new key for a user who is there");
  users.remove("bob");
  assert.throws(() => users.add("bob"), /move or delete/);
});
