import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ARM_MS,
  attachable,
  atWord,
  canSend,
  checkFile,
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
  MAX_PDF_BYTES,
  PDF,
  replaceAt,
  stepHistory,
} from "../../ui/src/composer.ts";

test("test_history_the_at_list_and_a_draft_are_read_around_the_caret", () => {
  // history walks back to older and forward to the empty input
  {
    const h = ["one", "two", "three"];
    let s = stepHistory(h, h.length, -1);
    assert.deepEqual(s, { at: 2, text: "three" });
    s = stepHistory(h, s?.at ?? -1, -1);
    assert.deepEqual(s, { at: 1, text: "two" });
    assert.deepEqual(stepHistory(h, 0, -1), null); // oldest: nowhere to go
    assert.deepEqual(stepHistory(h, 2, 1), { at: 3, text: "" }); // back to the empty input
    assert.equal(stepHistory(h, 3, 1), null);
    assert.equal(stepHistory([], 0, -1), null);
  }
  assert.deepEqual(atWord("see @src/ap", 11), { start: 4, end: 11, query: "src/ap" });
  assert.deepEqual(atWord("@", 1), { start: 0, end: 1, query: "" });
  assert.deepEqual(atWord("fix @src/app.ts now", 8), { start: 4, end: 15, query: "src" }); // caret inside the word
  assert.equal(atWord("mail me@home", 12), null); // not at a word start
  assert.equal(atWord("see @src now", 12), null); // caret past the word
  assert.deepEqual(atWord("a\n@b", 4), { start: 2, end: 4, query: "b" });
  // replace at puts the path and a space and keeps the rest
  {
    const t = "fix @sr now";
    const w = atWord(t, 7) ?? assert.fail("no @word");
    assert.deepEqual(replaceAt(t, w, "src/a.ts"), { text: "fix src/a.ts  now", caret: 13 });
    const end = "see @x";
    const w2 = atWord(end, 6) ?? assert.fail("no @word");
    assert.deepEqual(replaceAt(end, w2, "x.ts"), { text: "see x.ts ", caret: 9 });
  }
  assert.equal(keepClosed(4, 4), 4); // same @word: stays closed
  assert.equal(keepClosed(4, 9), null); // another @ opens again
  assert.equal(keepClosed(4, null), null); // text cleared or caret left
  assert.equal(keepClosed(null, 4), null);
  // a new message joins what is typed after a blank line and every key of the sheet is listed
  {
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
  }
  // history: one line walks both ways, a place outside the list goes nowhere useful
  assert.deepEqual(stepHistory(["only"], 1, -1), { at: 0, text: "only" });
  assert.equal(stepHistory(["only"], 0, -1), null);
  assert.deepEqual(stepHistory(["only"], 0, 1), { at: 1, text: "" });
  assert.equal(stepHistory(["only"], 5, 1), null);
  assert.deepEqual(stepHistory(["Tiếng Việt"], 1, -1), { at: 0, text: "Tiếng Việt" });
  // the @word: caret at the start or past the text, a tab or a newline before it, an emoji, two @ in a row
  const AT: [string, number, ReturnType<typeof atWord>][] = [
    ["", 0, null],
    ["@a", 0, null],
    ["x\t@a", 4, { start: 2, end: 4, query: "a" }],
    ["@@", 2, { start: 0, end: 2, query: "@" }],
    ["a@b", 3, null],
    ["see @tệp/đường", 14, { start: 4, end: 14, query: "tệp/đường" }],
    ["see @😀", 7, { start: 4, end: 7, query: "😀" }],
    ["@a b", 2, { start: 0, end: 2, query: "a" }],
    ["@a\nb", 2, { start: 0, end: 2, query: "a" }], // the word ends at a newline
  ];
  for (const [text, caret, want] of AT)
    assert.deepEqual(atWord(text, caret), want, `${JSON.stringify(text)} at ${caret}`);
  // a path with a space or a Vietnamese name goes in whole, with the one space after it
  const w = atWord("@a rest", 2) ?? assert.fail("no @word");
  assert.deepEqual(replaceAt("@a rest", w, "my dir/tệp.ts"), {
    text: "my dir/tệp.ts  rest",
    caret: 14,
  });
  // joining drafts keeps both texts exactly, blank ones included
  assert.equal(joinDraft("a\n", "b"), "a\n\n\nb");
  assert.equal(joinDraft("", ""), "");
});

test("test_what_can_be_sent_and_what_the_button_says_about_text_and_images", () => {
  // image checks count type and size
  {
    const png = { name: "a.png", type: "image/png", size: 10 };
    assert.equal(checkFile(png, 0), null);
    assert.equal(checkFile(png, 3), null);
    assert.match(checkFile(png, 4) ?? "", /Only 4 files/);
    assert.match(checkFile({ ...png, type: "image/svg+xml" }, 0) ?? "", /not a png/);
    assert.equal(checkFile({ ...png, size: MAX_IMAGE_BYTES }, 0), null);
    assert.match(checkFile({ ...png, size: MAX_IMAGE_BYTES + 1 }, 0) ?? "", /larger than 5 MB/);
    const pdf = { name: "a.pdf", type: PDF, size: MAX_PDF_BYTES };
    assert.equal(checkFile(pdf, 3), null);
    assert.match(checkFile({ ...pdf, size: MAX_PDF_BYTES + 1 }, 0) ?? "", /larger than 20 MB/);
  }
  assert.equal(deniesOnSend("read the docs first"), true);
  assert.equal(deniesOnSend("  /status "), false);
  assert.equal(deniesOnSend("/steer apply 2"), false);
  assert.equal(deniesOnSend("   "), false);
  assert.equal(deniesOnSend(""), false);
  assert.equal(deniesOnSend("", 1), true); // images alone are a message
  assert.equal(deniesOnSend("   ", 2), true);
  assert.equal(deniesOnSend("/status", 1), false); // a command takes no image, and denies nothing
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
  assert.equal(isTyping("", 0), false);
  assert.equal(isTyping("", 1), true);
  assert.equal(isTyping("a", 0), true);
  // only the files that are images or PDFs are taken, from a list, from nothing at all
  assert.deepEqual(attachable(null), []);
  assert.deepEqual(attachable([]), []);
  assert.deepEqual(
    attachable([
      { type: "image/png" },
      { type: "text/plain" },
      { type: PDF },
      { type: "image/svg+xml" },
      { type: "" },
    ]),
    [{ type: "image/png" }, { type: PDF }, { type: "image/svg+xml" }],
  ); // svg is an image to take; checkFile then says it is not a png
  // every type that fits passes, one that does not names the file, and the count is checked first
  for (const type of ["image/png", "image/jpeg", "image/gif", "image/webp"])
    assert.equal(checkFile({ name: "a", type, size: 1 }, 3), null, type);
  assert.match(
    checkFile({ name: "bức ảnh.bmp", type: "image/bmp", size: 1 }, 0) ?? "",
    /^bức ảnh\.bmp is not a png/,
  );
  assert.match(
    checkFile({ name: "a", type: "image/bmp", size: MAX_IMAGE_BYTES + 1 }, 4) ?? "",
    /Only 4 files/,
  );
  assert.equal(checkFile({ name: "a", type: "image/png", size: 0 }, 0), null);
  // whitespace-only text is nothing to send, an odd space too, and a lone slash is a command
  assert.equal(canSend("\n\t ", 0), false);
  assert.equal(canSend("\u00a0", 0), false);
  assert.equal(deniesOnSend("/", 0), false);
  assert.equal(deniesOnSend("text /not-a-command"), true);
  assert.equal(isTyping(" ", 0), true); // a blank is still typing; Stop stays hidden
  assert.equal(isStop(true, " ", 0), false);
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

test("test_every_key_of_the_composer_means_one_thing_for_each_state", () => {
  assert.equal(composerKey(press("Enter"), works), "send");
  assert.equal(composerKey(press("Enter"), idle), "send");
  assert.equal(composerKey(press("Enter", { ctrlKey: true }), works), "followUp");
  assert.equal(composerKey(press("Enter", { metaKey: true }), works), "followUp");
  assert.equal(composerKey(press("q", { ctrlKey: true }), works), "followUp");
  assert.equal(composerKey(press("Q", { ctrlKey: true }), works), "followUp");
  assert.equal(composerKey(press("q"), works), null);
  assert.equal(composerKey(press("q", { ctrlKey: true, shiftKey: true }), works), null);
  assert.equal(composerKey(press("Enter", { shiftKey: true }), works), null);
  // alt up and shift up take a queued message back only when one is queued
  {
    const q = { ...works, queued: true };
    assert.equal(composerKey(press("ArrowUp", { altKey: true }), q), "dequeue");
    assert.equal(composerKey(press("ArrowUp", { shiftKey: true }), q), "dequeue");
    // nothing queued: Shift+Up stays a text selection, Alt+Up does nothing
    assert.equal(composerKey(press("ArrowUp", { shiftKey: true }), works), null);
    assert.equal(composerKey(press("ArrowUp", { altKey: true }), works), null);
    assert.equal(composerKey(press("ArrowDown", { altKey: true }), q), null);
  }
  assert.equal(composerKey(press("ArrowUp"), idle), "history");
  assert.equal(composerKey(press("ArrowDown"), idle), "history");
  assert.equal(composerKey(press("ArrowUp"), { ...idle, walking: false }), null);
  // Alt+Up in an empty input used to walk the history; it takes a queued message back or does nothing
  assert.notEqual(composerKey(press("ArrowUp", { altKey: true }), idle), "history");
  assert.notEqual(composerKey(press("ArrowUp", { shiftKey: true }), idle), "history");
  assert.notEqual(composerKey(press("ArrowDown", { shiftKey: true }), idle), "history");
  assert.equal(composerKey(press("Escape"), works), "stop");
  assert.equal(composerKey(press("Escape"), idle), null);
  assert.equal(composerKey(press("Enter", { ctrlKey: true }), waits(ARM_MS)), "approve");
  assert.equal(composerKey(press("Enter", { metaKey: true }), waits(ARM_MS + 1)), "approve");
  assert.equal(composerKey(press("Escape"), waits(10)), "deny"); // Esc is never held back
  assert.equal(composerKey(press("Escape"), waits(10, { turnRuns: false })), "deny");
  // with a tool call waiting enter with text sends it as deny and send message
  {
    const text = waits(ARM_MS, { empty: false });
    assert.equal(composerKey(press("Enter"), text), "send"); // the server denies the call and steers
    // Ctrl+Enter with text is no approval: it queues the text as a follow-up, the call stays up
    assert.equal(composerKey(press("Enter", { ctrlKey: true }), text), "followUp");
  }
  for (const ms of [0, 100, ARM_MS - 1]) {
    assert.equal(composerKey(press("Enter", { ctrlKey: true }), waits(ms)), "ignore");
    assert.equal(composerKey(press("Enter"), waits(ms)), "ignore");
    assert.equal(composerKey(press("Enter"), waits(ms, { empty: false })), "ignore");
  }
  assert.equal(composerKey(press("Enter"), waits(ARM_MS, { empty: false })), "send");
  // keys that mean nothing here are plain typing, in every state
  for (const state of [idle, works, waits(ARM_MS), waits(0), { ...works, queued: true }]) {
    for (const key of ["a", "Tab", "ArrowLeft", " ", "Backspace", "Enter "]) {
      assert.equal(
        composerKey(press(key), state),
        null,
        `${JSON.stringify(key)} in ${JSON.stringify(state)}`,
      );
    }
    // Ctrl+Alt+Q and Cmd+Q are not the follow-up key; Shift+Enter is a new line even with a call waiting
    assert.equal(composerKey(press("q", { ctrlKey: true, altKey: true }), state), null);
    assert.equal(composerKey(press("q", { ctrlKey: true, metaKey: true }), state), null);
    assert.equal(composerKey(press("Enter", { shiftKey: true, ctrlKey: true }), state), null);
  }
  // the up key with a call waiting still walks the history or takes a queued message back
  assert.equal(composerKey(press("ArrowUp"), waits(0)), "history");
  assert.equal(
    composerKey(press("ArrowUp", { altKey: true }), waits(0, { queued: true })),
    "dequeue",
  );
  // Esc ignores the modifiers: it stops a running turn and does nothing on an idle chat
  assert.equal(composerKey(press("Escape", { shiftKey: true }), idle), null);
  assert.equal(composerKey(press("Escape", { shiftKey: true }), works), "stop");
});

test("test_the_sheet_lists_every_key_and_says_what_the_keys_do", () => {
  // the sheet says cmd enter works like ctrl enter and that the first half second holds enter and ctrl enter with text
  {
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
  }
});
