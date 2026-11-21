import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ValueError } from "../src/compat.ts";
import { Role } from "../src/domain.ts";
import { Roster } from "../src/roster.ts";
import { tmpDir } from "./helpers.ts";

test("test_copy_template_makes_a_live_editable_persona", () => {
  const roster = new Roster(tmpDir());
  const before = roster.persona(Role.SOFTWARE_ENGINEER);
  const dst = roster.copyTemplate("software-engineer");
  assert.ok(existsSync(path.join(dst, "SOUL.md")) && existsSync(path.join(dst, "BEHAVIOR.md")));
  assert.deepEqual(roster.persona(Role.SOFTWARE_ENGINEER), before); // 1:1 copy: nothing changes until edited
  writeFileSync(path.join(dst, "SOUL.md"), "You are the Go backend engineer.", "utf-8");
  assert.ok(
    roster.persona(Role.SOFTWARE_ENGINEER)[1].startsWith("You are the Go backend engineer."),
  );
  for (const bad of ["software-engineer", "nope"]) {
    assert.throws(() => roster.copyTemplate(bad), ValueError);
  }
});
