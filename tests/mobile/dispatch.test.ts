import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildDispatchPayload,
  DISPATCH_DEFAULTS_KEY,
  DispatchDefaults,
  type DispatchPick,
  newMobileChatId,
  REJECT_PRESETS,
} from "../../mobile/src/dispatch.ts";
import type { KeyValueStore } from "../../mobile/src/machines.ts";

class MemoryStore implements KeyValueStore {
  readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

test("test_dispatch_clamps_capabilities_persists_per_project_defaults_and_generates_valid_chat_ids", () => {
  // Chat ID format compatible with UiLog.chats() (requires ":" and web:<8hex>)
  const generated = newMobileChatId();
  assert.match(generated, /^web:[0-9a-f]{8}$/);
  assert.equal(/:/.test(generated), true);
  assert.equal(
    newMobileChatId(() => "a1b2c3d4"),
    "web:a1b2c3d4",
  );
  assert.equal(
    newMobileChatId(() => "DEAD-BEEF-9999"),
    "web:deadbeef",
  );

  // REJECT_PRESETS provides concise non-empty quick reasons
  assert.ok(REJECT_PRESETS.length >= 3);
  for (const preset of REJECT_PRESETS) {
    assert.equal(typeof preset, "string");
    assert.ok(preset.trim().length > 0);
  }

  // Empty text + no images is rejected
  const basePick: DispatchPick = {
    mode: "team",
    place: "copy",
    model: "claude-sonnet-5-5",
    effort: "high",
  };
  const emptyRes = buildDispatchPayload({
    text: "   ",
    chat: generated,
    pick: basePick,
    status: { flows: true, copies: true },
  });
  assert.equal(emptyRes.ok, false);

  // Commands with images are rejected
  const cmdImgRes = buildDispatchPayload({
    text: "/status",
    chat: generated,
    pick: basePick,
    status: { flows: true, copies: true },
    images: [{ media_type: "image/png", data: "YWJj" }],
  });
  assert.equal(cmdImgRes.ok, false);

  // Clamps mode: "team" -> "one" when flows: false and place: "copy" -> "folder" when copies: false
  const clampedBoth = buildDispatchPayload({
    text: "  Fix login  ",
    chat: generated,
    pick: basePick,
    status: { flows: false, copies: false },
  });
  assert.deepEqual(clampedBoth, {
    ok: true,
    body: {
      text: "Fix login",
      chat: generated,
      model: "claude-sonnet-5-5",
      effort: "high",
      mode: "one",
      place: "folder",
    },
  });

  // Clamps place: "copy" -> "folder" when mode is "one" and copies: false
  const clampedCopy = buildDispatchPayload({
    text: "Fix login",
    chat: generated,
    pick: { ...basePick, mode: "one", place: "copy" },
    status: { flows: true, copies: false },
  });
  assert.deepEqual(clampedCopy, {
    ok: true,
    body: {
      text: "Fix login",
      chat: generated,
      model: "claude-sonnet-5-5",
      effort: "high",
      mode: "one",
      place: "folder",
    },
  });

  // Keeps mode: "team" when flows: true and omits copy-only place
  const teamOk = buildDispatchPayload({
    text: "Build auth",
    chat: generated,
    pick: basePick,
    status: { flows: true, copies: true },
  });
  assert.deepEqual(teamOk, {
    ok: true,
    body: {
      text: "Build auth",
      chat: generated,
      model: "claude-sonnet-5-5",
      effort: "high",
      mode: "team",
    },
  });

  // Allows image-only messages
  const imgOnly = buildDispatchPayload({
    text: "",
    chat: generated,
    pick: { mode: "one", place: "copy", model: "auto", effort: "auto" },
    status: { flows: true, copies: true },
    images: [{ media_type: "image/png", data: "YWJj" }],
  });
  assert.deepEqual(imgOnly, {
    ok: true,
    body: {
      text: "",
      chat: generated,
      model: "auto",
      effort: "auto",
      mode: "one",
      place: "copy",
      images: [{ media_type: "image/png", data: "YWJj" }],
    },
  });

  // DispatchDefaults stores separate picks per (machineId, repo) and recovers from corrupt JSON
  const kv = new MemoryStore();
  const defaults = new DispatchDefaults(kv);
  const repoA = "C:\\Users\\Nguyễn\\My Project";
  const repoB = "/home/user/other";

  assert.deepEqual(defaults.get("m1", repoA), {
    mode: "one",
    place: "copy",
    model: "auto",
    effort: "auto",
  });

  defaults.set("m1", repoA, {
    mode: "team",
    place: "folder",
    model: "claude-opus-5-5",
    effort: "high",
  });
  defaults.set("m2", repoA, {
    mode: "one",
    place: "folder",
    model: "claude-haiku-5-5",
    effort: "low",
  });
  defaults.set("m1", repoB, {
    mode: "one",
    place: "copy",
    model: "auto",
    effort: "medium",
  });

  const reloaded = new DispatchDefaults(kv);
  assert.deepEqual(reloaded.get("m1", repoA), {
    mode: "team",
    place: "folder",
    model: "claude-opus-5-5",
    effort: "high",
  });
  assert.deepEqual(reloaded.get("m2", repoA), {
    mode: "one",
    place: "folder",
    model: "claude-haiku-5-5",
    effort: "low",
  });
  assert.deepEqual(reloaded.get("m1", repoB), {
    mode: "one",
    place: "copy",
    model: "auto",
    effort: "medium",
  });

  // Corrupt storage recovers gracefully to defaults
  for (const corrupt of ["{not json", "null", "[]", '"bad"', "123"]) {
    kv.setItem(DISPATCH_DEFAULTS_KEY, corrupt);
    assert.deepEqual(
      new DispatchDefaults(kv).get("m1", repoA),
      { mode: "one", place: "copy", model: "auto", effort: "auto" },
      corrupt,
    );
  }
  kv.setItem(
    DISPATCH_DEFAULTS_KEY,
    JSON.stringify({
      [JSON.stringify(["m1", repoA])]: { mode: "bogus", place: 123, model: "", effort: null },
    }),
  );
  assert.deepEqual(new DispatchDefaults(kv).get("m1", repoA), {
    mode: "one",
    place: "copy",
    model: "auto",
    effort: "auto",
  });
});
