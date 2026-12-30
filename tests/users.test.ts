import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { LOCAL, Users } from "../src/core/users.ts";
import { tmpDir } from "./support/helpers.ts";

test("test_users_are_kept_as_hashes_read_back_by_key_and_listed_removed_and_named_safely", () => {
  const dir = tmpDir();
  const file = path.join(dir, "users.json");
  const users = new Users(file);
  assert.deepEqual(users.all(), [], "no file yet");
  assert.equal(users.who("hc_nothing"), null);
  assert.equal(users.remove("ann"), false, "nothing to remove, and no failure");

  const key = users.add("ann", true);
  assert.match(key, /^hc_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(readdirSync(dir), ["users.json"], "a write leaves no temp file");
  assert.ok(!readFileSync(file, "utf-8").includes(key), "the key is never kept in the clear");
  assert.deepEqual(
    new Users(file).who(key),
    { name: "ann", admin: true },
    "another object, the same file",
  );
  assert.equal(users.who("hc_nope"), null);
  assert.equal(users.who(""), null);
  assert.equal(users.who(`${key} `), null, "the whole key, nothing around it");
  assert.equal(users.who(key.slice(0, -1)), null);

  const bobKey = users.add("bob");
  assert.deepEqual(users.who(bobKey), { name: "bob", admin: false });
  assert.notEqual(bobKey, key);
  const fresh = users.add("bob", true);
  assert.equal(users.who(bobKey), null);
  assert.deepEqual(users.who(fresh), { name: "bob", admin: true });

  for (const name of ["z", "a.b", "0x", "ok"]) users.add(name);
  assert.deepEqual(
    users.all().map((u) => u.name),
    ["0x", "a.b", "ann", "bob", "ok", "z"],
  );
  assert.deepEqual(LOCAL, { name: "", admin: true });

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
    users.who(carolKey),
    { name: "carol", admin: false },
    "a change on disk is seen",
  );
  otherProcess.remove("carol");
  assert.equal(users.who(carolKey), null, "a removal on disk is seen");

  assert.ok(users.remove("ann"));
  assert.ok(!users.remove("ann"));
  assert.equal(users.who(key), null);
  assert.equal(users.remove("constructor"), false, "an Object.prototype name is no user");
  assert.ok(users.all().every((u) => u.name !== "ann"));
});
