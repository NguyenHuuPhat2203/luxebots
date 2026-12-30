import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  InMemorySessionStore,
  isClaudeSession,
  JsonSessionStore,
  migratedSessionKey,
} from "../src/brains/sessions.ts";
import { Role } from "../src/core/domain.ts";
import { InvalidValueError } from "../src/std/errors.ts";
import { temporaryFolder } from "./support/helpers.ts";

test("test_a_session_store_keeps_each_chats_sessions_apart_clears_them_and_reads_the_old_keys_as_todays", () => {
  {
    const file = path.join(temporaryFolder(), "sessions.json");
    writeFileSync(file, "{not json");
    assert.throws(
      () => new JsonSessionStore(file).get("f", Role.TECH_LEAD),
      (e) => e instanceof InvalidValueError && e.message.startsWith(file),
    );
  }

  {
    const store = new JsonSessionStore(path.join(temporaryFolder(), "none.json"));
    assert.equal(store.get("f", Role.TECH_LEAD), null);
  }

  {
    const file = path.join(temporaryFolder(), "sessions.json");
    const store = new JsonSessionStore(file);
    assert.equal(store.get("FEAT-1", Role.BUSINESS_ANALYST), null);
    store.set("FEAT-1", Role.BUSINESS_ANALYST, "abc");
    store.set("FEAT-1", Role.QUALITY_ASSURANCE, "def");
    assert.equal(new JsonSessionStore(file).get("FEAT-1", Role.BUSINESS_ANALYST), "abc");
  }

  {
    const file = path.join(temporaryFolder(), "sessions.json");
    writeFileSync(
      file,
      JSON.stringify({
        "department:hr:tech-lead": "s-hr",
        "department:inbox:web:1:tech-lead": "s-desk",
        "web:1:software-engineer": "s-dev",
        "f00d:tech-lead": "s-plan",
      }),
    );
    const store = new JsonSessionStore(file);
    assert.equal(store.get("", "department:hr"), "s-hr");
    assert.equal(store.get("web:1", "department:inbox"), "s-desk");
    assert.equal(store.get("f00d", Role.TECH_LEAD), "s-plan");
    assert.deepEqual(store.openRoles("web:1").sort(), ["department:inbox", "software-engineer"]);
    assert.deepEqual(store.openRoles(""), ["department:hr"]);
    store.clearAll("web:1");
    assert.deepEqual(new JsonSessionStore(file).openRoles("web:1"), []);
    assert.equal(new JsonSessionStore(file).get("", "department:hr"), "s-hr");
  }

  {
    const file = path.join(temporaryFolder(), "sessions.json");
    for (const store of [new InMemorySessionStore(), new JsonSessionStore(file)]) {
      const kind = store.constructor.name;
      assert.deepEqual(store.openRoles("c1"), [], kind);
      store.set("c1", Role.TECH_LEAD, "a");
      store.set("c1", "department:hr", "b");
      store.set("c1", "empty", "");
      store.set("c10", Role.TECH_LEAD, "other chat");
      store.set("web:1", Role.SOFTWARE_ENGINEER, "colon in the channel");
      assert.deepEqual(store.openRoles("c1").sort(), ["department:hr", Role.TECH_LEAD], kind);
      assert.deepEqual(store.openRoles("web:1"), [Role.SOFTWARE_ENGINEER], kind);
      store.clear("c1", Role.TECH_LEAD);
      store.clear("c1", Role.TECH_LEAD);
      assert.equal(store.get("c1", Role.TECH_LEAD), null, kind);
      assert.deepEqual(store.clearAll("c1"), ["department:hr"], kind);
      assert.deepEqual(store.clearAll("c1"), [], kind);
      assert.equal(store.get("c10", Role.TECH_LEAD), "other chat", kind);
      assert.equal(store.get("web:1", Role.SOFTWARE_ENGINEER), "colon in the channel", kind);
      assert.equal(store.get("nobody", "nothing"), null, kind);
    }
    for (const [key, want] of [
      ["department:hr:tech-lead", ":department:hr"],
      ["department:inbox:web:1:tech-lead", "web:1:department:inbox"],
      ["department:a:b:tech-lead", "b:department:a"],
      ["web:1:tech-lead", "web:1:tech-lead"],
      ["f00d:software-engineer", "f00d:software-engineer"],
      ["", ""],
    ] as const) {
      assert.equal(migratedSessionKey(key), want, key);
    }
    for (const [id, want] of [
      ["abc-123", true],
      ["", true],
      ["openai:T1", false],
      ["google:C", false],
    ] as const) {
      assert.equal(isClaudeSession(id), want, id);
    }
  }
});

test("test_a_json_session_store_sees_what_was_written_to_its_file_after_it_last_read_it", () => {
  const file = path.join(temporaryFolder(), "sessions.json");
  const reader = new JsonSessionStore(file);
  assert.equal(reader.get("c1", Role.TECH_LEAD), null);
  new JsonSessionStore(file).set("c1", Role.TECH_LEAD, "first");
  assert.equal(reader.get("c1", Role.TECH_LEAD), "first");
  new JsonSessionStore(file).set("c1", Role.TECH_LEAD, "second, and longer");
  assert.equal(reader.get("c1", Role.TECH_LEAD), "second, and longer");
});
