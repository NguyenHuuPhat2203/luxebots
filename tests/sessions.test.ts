import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  currentKey,
  InMemorySessionStore,
  isClaudeSession,
  JsonSessionStore,
} from "../src/brains/sessions.ts";
import { Role } from "../src/core/domain.ts";
import { InvalidValueError } from "../src/std/compat.ts";
import { tmpDir } from "./support/helpers.ts";

test("test_a_session_store_keeps_each_chats_sessions_apart_clears_them_and_reads_the_old_keys_as_todays", () => {
  // a session store reads writes and reopens its file and a broken one names itself
  {
    // a broken sessions file is an error that names the file
    const file = path.join(tmpDir(), "sessions.json");
    writeFileSync(file, "{not json");
    assert.throws(
      () => new JsonSessionStore(file).get("f", Role.TECH_LEAD),
      (e) => e instanceof InvalidValueError && e.message.startsWith(file),
    );
  }

  {
    // no sessions file is no session
    const store = new JsonSessionStore(path.join(tmpDir(), "none.json"));
    assert.equal(store.get("f", Role.TECH_LEAD), null);
  }

  {
    // json session store roundtrip
    const file = path.join(tmpDir(), "sessions.json");
    const store = new JsonSessionStore(file);
    assert.equal(store.get("FEAT-1", Role.BUSINESS_ANALYST), null);
    store.set("FEAT-1", Role.BUSINESS_ANALYST, "abc");
    store.set("FEAT-1", Role.QUALITY_ASSURANCE, "def");
    assert.equal(new JsonSessionStore(file).get("FEAT-1", Role.BUSINESS_ANALYST), "abc");
  }

  {
    // a department session saved on a channel of its own is the chats and new clears it
    const file = path.join(tmpDir(), "sessions.json");
    // as a build from before sessions had names wrote it
    writeFileSync(
      file,
      JSON.stringify({
        "department:hr:tech-lead": "s-hr", // the default chat ""
        "department:inbox:web:1:tech-lead": "s-desk",
        "web:1:software-engineer": "s-dev",
        "f00d:tech-lead": "s-plan", // a feature's planner is nobody's department
      }),
    );
    const store = new JsonSessionStore(file);
    assert.equal(store.get("", "department:hr"), "s-hr");
    assert.equal(store.get("web:1", "department:inbox"), "s-desk");
    assert.equal(store.get("f00d", Role.TECH_LEAD), "s-plan");
    assert.deepEqual(store.open("web:1").sort(), ["department:inbox", "software-engineer"]);
    assert.deepEqual(store.open(""), ["department:hr"]);
    store.clearAll("web:1");
    assert.deepEqual(new JsonSessionStore(file).open("web:1"), []);
    assert.equal(new JsonSessionStore(file).get("", "department:hr"), "s-hr"); // another chat's stays
  }

  {
    // both stores open clear and clear all by channel and the old keys read as todays
    const file = path.join(tmpDir(), "sessions.json");
    for (const store of [new InMemorySessionStore(), new JsonSessionStore(file)]) {
      const kind = store.constructor.name;
      assert.deepEqual(store.open("c1"), [], kind);
      store.set("c1", Role.TECH_LEAD, "a");
      store.set("c1", "department:hr", "b");
      store.set("c1", "empty", ""); // an empty id is no open session
      store.set("c10", Role.TECH_LEAD, "other chat"); // "c1" is not a prefix of "c10"'s channel
      store.set("web:1", Role.SOFTWARE_ENGINEER, "colon in the channel");
      assert.deepEqual(store.open("c1").sort(), ["department:hr", Role.TECH_LEAD], kind);
      assert.deepEqual(store.open("web:1"), [Role.SOFTWARE_ENGINEER], kind);
      store.clear("c1", Role.TECH_LEAD);
      store.clear("c1", Role.TECH_LEAD); // twice: nothing to forget
      assert.equal(store.get("c1", Role.TECH_LEAD), null, kind);
      assert.deepEqual(store.clearAll("c1"), ["department:hr"], kind);
      assert.deepEqual(store.clearAll("c1"), [], kind); // nothing left: nothing written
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
      assert.equal(currentKey(key), want, key);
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
