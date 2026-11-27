import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ARM_MS,
  atWord,
  canSend,
  checkImage,
  composerKey,
  deniesOnSend,
  isStop,
  isTyping,
  joinDraft,
  KEYS,
  type KeyEvent,
  type KeyState,
  keepClosed,
  MAX_IMAGE_BYTES,
  replaceAt,
  stepHistory,
} from "../../web/src/compose.ts";

test("test_history_walks_back_to_older_and_forward_to_the_empty_input", () => {
  const h = ["one", "two", "three"];
  let s = stepHistory(h, h.length, -1);
  assert.deepEqual(s, { at: 2, text: "three" });
  s = stepHistory(h, s?.at ?? -1, -1);
  assert.deepEqual(s, { at: 1, text: "two" });
  assert.deepEqual(stepHistory(h, 0, -1), null); // oldest: nowhere to go
  assert.deepEqual(stepHistory(h, 2, 1), { at: 3, text: "" }); // back to the empty input
  assert.equal(stepHistory(h, 3, 1), null);
  assert.equal(stepHistory([], 0, -1), null);
});

test("test_at_word_is_read_around_the_caret_and_needs_a_word_start", () => {
  assert.deepEqual(atWord("see @src/ap", 11), { start: 4, end: 11, query: "src/ap" });
  assert.deepEqual(atWord("@", 1), { start: 0, end: 1, query: "" });
  assert.deepEqual(atWord("fix @src/app.ts now", 8), { start: 4, end: 15, query: "src" }); // caret inside the word
  assert.equal(atWord("mail me@home", 12), null); // not at a word start
  assert.equal(atWord("see @src now", 12), null); // caret past the word
  assert.deepEqual(atWord("a\n@b", 4), { start: 2, end: 4, query: "b" });
});

test("test_replace_at_puts_the_path_and_a_space_and_keeps_the_rest", () => {
  const t = "fix @sr now";
  const w = atWord(t, 7) ?? assert.fail("no @word");
  assert.deepEqual(replaceAt(t, w, "src/a.ts"), { text: "fix src/a.ts  now", caret: 13 });
  const end = "see @x";
  const w2 = atWord(end, 6) ?? assert.fail("no @word");
  assert.deepEqual(replaceAt(end, w2, "x.ts"), { text: "see x.ts ", caret: 9 });
});

test("test_image_checks_count_type_and_size", () => {
  const png = { name: "a.png", type: "image/png", size: 10 };
  assert.equal(checkImage(png, 0), null);
  assert.equal(checkImage(png, 3), null);
  assert.match(checkImage(png, 4) ?? "", /Only 4 images/);
  assert.match(checkImage({ ...png, type: "image/svg+xml" }, 0) ?? "", /not a png/);
  assert.equal(checkImage({ ...png, size: MAX_IMAGE_BYTES }, 0), null);
  assert.match(checkImage({ ...png, size: MAX_IMAGE_BYTES + 1 }, 0) ?? "", /larger than 5 MB/);
});

test("test_esc_on_the_at_list_closes_only_that_word", () => {
  assert.equal(keepClosed(4, 4), 4); // same @word: stays closed
  assert.equal(keepClosed(4, 9), null); // another @ opens again
  assert.equal(keepClosed(4, null), null); // text cleared or caret left
  assert.equal(keepClosed(null, 4), null);
});

const press = (key: string, mods: Partial<KeyEvent> = {}): KeyEvent => ({
  key,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});
const idle: KeyState = {
  turnRuns: false,
  empty: true,
  queued: false,
  walking: true,
  slipFor: null,
};
const works: KeyState = { ...idle, turnRuns: true };
const waits = (ms: number, more: Partial<KeyState> = {}): KeyState => ({
  ...works,
  slipFor: ms,
  ...more,
});

test("test_enter_sends_ctrl_enter_and_ctrl_q_queue_a_follow_up_and_shift_enter_is_a_new_line", () => {
  assert.equal(composerKey(press("Enter"), works), "send");
  assert.equal(composerKey(press("Enter"), idle), "send");
  assert.equal(composerKey(press("Enter", { ctrlKey: true }), works), "followUp");
  assert.equal(composerKey(press("Enter", { metaKey: true }), works), "followUp");
  assert.equal(composerKey(press("q", { ctrlKey: true }), works), "followUp");
  assert.equal(composerKey(press("Q", { ctrlKey: true }), works), "followUp");
  assert.equal(composerKey(press("q"), works), null);
  assert.equal(composerKey(press("q", { ctrlKey: true, shiftKey: true }), works), null);
  assert.equal(composerKey(press("Enter", { shiftKey: true }), works), null);
});

test("test_alt_up_and_shift_up_take_a_queued_message_back_only_when_one_is_queued", () => {
  const q = { ...works, queued: true };
  assert.equal(composerKey(press("ArrowUp", { altKey: true }), q), "dequeue");
  assert.equal(composerKey(press("ArrowUp", { shiftKey: true }), q), "dequeue");
  // nothing queued: Shift+Up stays a text selection, Alt+Up does nothing
  assert.equal(composerKey(press("ArrowUp", { shiftKey: true }), works), null);
  assert.equal(composerKey(press("ArrowUp", { altKey: true }), works), null);
  assert.equal(composerKey(press("ArrowDown", { altKey: true }), q), null);
});

test("test_up_and_down_walk_the_history_but_not_with_alt_or_shift", () => {
  assert.equal(composerKey(press("ArrowUp"), idle), "history");
  assert.equal(composerKey(press("ArrowDown"), idle), "history");
  assert.equal(composerKey(press("ArrowUp"), { ...idle, walking: false }), null);
  // Alt+Up in an empty input used to walk the history; it takes a queued message back or does nothing
  assert.notEqual(composerKey(press("ArrowUp", { altKey: true }), idle), "history");
  assert.notEqual(composerKey(press("ArrowUp", { shiftKey: true }), idle), "history");
  assert.notEqual(composerKey(press("ArrowDown", { shiftKey: true }), idle), "history");
});

test("test_esc_stops_the_turn_while_the_agent_works_and_does_nothing_when_idle", () => {
  assert.equal(composerKey(press("Escape"), works), "stop");
  assert.equal(composerKey(press("Escape"), idle), null);
});

test("test_with_a_tool_call_waiting_an_empty_input_approves_on_ctrl_enter_and_denies_on_esc", () => {
  assert.equal(composerKey(press("Enter", { ctrlKey: true }), waits(ARM_MS)), "approve");
  assert.equal(composerKey(press("Enter", { metaKey: true }), waits(ARM_MS + 1)), "approve");
  assert.equal(composerKey(press("Escape"), waits(10)), "deny"); // Esc is never held back
  assert.equal(composerKey(press("Escape"), waits(10, { turnRuns: false })), "deny");
});

test("test_with_a_tool_call_waiting_enter_with_text_sends_it_as_deny_and_send_message", () => {
  const text = waits(ARM_MS, { empty: false });
  assert.equal(composerKey(press("Enter"), text), "send"); // the server denies the call and steers
  // Ctrl+Enter with text is no approval: it queues the text as a follow-up, the call stays up
  assert.equal(composerKey(press("Enter", { ctrlKey: true }), text), "followUp");
});

test("test_enter_and_the_approve_key_are_ignored_for_the_first_half_second_of_a_slip", () => {
  for (const ms of [0, 100, ARM_MS - 1]) {
    assert.equal(composerKey(press("Enter", { ctrlKey: true }), waits(ms)), "ignore");
    assert.equal(composerKey(press("Enter"), waits(ms)), "ignore");
    assert.equal(composerKey(press("Enter"), waits(ms, { empty: false })), "ignore");
  }
  assert.equal(composerKey(press("Enter"), waits(ARM_MS, { empty: false })), "send");
});

test("test_a_new_message_joins_what_is_typed_after_a_blank_line_and_every_key_of_the_sheet_is_listed", () => {
  assert.equal(joinDraft("back", "typed"), "back\n\ntyped");
  assert.equal(joinDraft("back", ""), "back");
  assert.equal(joinDraft("", "typed"), "typed");
  const chords = new Set(KEYS.flatMap((k) => k.keys.map((c) => c.join("+"))));
  for (const want of [
    "Enter",
    "Ctrl+Enter",
    "Ctrl+Q",
    "Alt+Up",
    "Shift+Up",
    "Up",
    "Down",
    "Esc",
    "Shift+Enter",
  ]) {
    assert.ok(chords.has(want), `the sheet lists ${want}`);
  }
  const says = (chord: string) =>
    KEYS.filter((k) => k.keys.some((c) => c.join("+") === chord)).map((k) => k.does);
  assert.ok(says("Ctrl+Enter").some((d) => /approve/i.test(d)));
  assert.ok(says("Esc").some((d) => /deny/i.test(d)));
  assert.ok(says("Enter").some((d) => /deny it and send/i.test(d)));
});

test("test_deny_and_send_message_is_for_text_a_slash_line_is_a_command_that_denies_nothing", () => {
  assert.equal(deniesOnSend("read the docs first"), true);
  assert.equal(deniesOnSend("  /status "), false);
  assert.equal(deniesOnSend("/steer apply 2"), false);
  assert.equal(deniesOnSend("   "), false);
  assert.equal(deniesOnSend(""), false);
  assert.equal(deniesOnSend("", 1), true); // images alone are a message
  assert.equal(deniesOnSend("   ", 2), true);
  assert.equal(deniesOnSend("/status", 1), false); // a command takes no image, and denies nothing
});

test("test_images_alone_can_be_sent_and_the_button_is_stop_only_when_the_input_is_empty", () => {
  assert.equal(canSend("", 0), false);
  assert.equal(canSend("  ", 0), false);
  assert.equal(canSend("", 1), true);
  assert.equal(canSend("hi", 0), true);
  assert.equal(isStop(true, "", 0), true);
  assert.equal(isStop(true, "", 1), false); // an image to send: not Stop
  assert.equal(isStop(true, "hi", 0), false);
  assert.equal(isStop(false, "", 0), false);
  // a tool call waits: Enter with only images sends (the deny); Ctrl+Enter with nothing at all approves
  assert.equal(composerKey(press("Enter"), waits(ARM_MS, { empty: false })), "send");
  assert.equal(composerKey(press("Enter", { ctrlKey: true }), waits(ARM_MS)), "approve");
});

test("test_pasted_images_alone_count_as_the_human_writing", () => {
  assert.equal(isTyping("", 0), false);
  assert.equal(isTyping("", 1), true);
  assert.equal(isTyping("a", 0), true);
});

test("test_the_sheet_says_cmd_enter_works_like_ctrl_enter_and_that_the_first_half_second_holds_enter_and_ctrl_enter_with_text", () => {
  const chords = (does: RegExp) =>
    KEYS.filter((k) => does.test(k.does)).flatMap((k) => k.keys.map((c) => c.join("+")));
  assert.ok(chords(/queue a follow-up/).includes("Cmd+Enter"));
  assert.ok(chords(/approve it/).includes("Cmd+Enter"));
  assert.ok(KEYS.some((k) => /half second/.test(k.does) && /with text/.test(k.does)));
  // what the sheet says is what the keys do: Ctrl+Enter with text is held too, Esc is not
  const held: KeyState = { ...works, slipFor: ARM_MS - 1, empty: false };
  assert.equal(composerKey(press("Enter", { ctrlKey: true }), held), "ignore");
  assert.equal(composerKey(press("Enter", { metaKey: true }), held), "ignore");
  assert.equal(composerKey(press("Escape"), held), "deny");
});
