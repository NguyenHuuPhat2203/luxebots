import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Users } from "../src/core/users.ts";

test("test_users_save_leaves_no_tmp_file_and_reads_back", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lx-users-"));
  try {
    const users = new Users(path.join(dir, "users.json"));
    const key = users.add("ann", true);
    assert.deepEqual(readdirSync(dir), ["users.json"]);
    assert.deepEqual(new Users(path.join(dir, "users.json")).who(key), {
      name: "ann",
      admin: true,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
