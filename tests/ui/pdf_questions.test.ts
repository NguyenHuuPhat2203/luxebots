import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMessage, PdfSpot, QueueView } from "../../src/core/wire.ts";
import type { Piece } from "../../ui/src/pdf_layout.ts";
import { findIn, labelOf, threadsOf } from "../../ui/src/pdf_questions.ts";

const CHAT_ID = "web:1";
const spot = (thread: string, file = "a.pdf"): PdfSpot => ({
  thread,
  file,
  page: 1,
  box: [0, 0, 1, 1],
  label: thread,
  quote: "",
});
const ask = (id: string, text: string, about?: PdfSpot, told = false): ChannelMessage => ({
  type: "human",
  channel: CHAT_ID,
  text,
  client: id,
  ...(told ? { told: true } : {}),
  ...(about ? { about } : {}),
});
const trace = (kind: string, text = "", more: object = {}): ChannelMessage =>
  ({
    type: "trace",
    channel: CHAT_ID,
    role: "software-engineer",
    tool: null,
    call: null,
    parent: null,
    input: null,
    kind,
    text,
    ...more,
  }) as ChannelMessage;
const said = (text: string): ChannelMessage => ({ type: "notify", channel: CHAT_ID, text });
const rows = (msgs: ChannelMessage[], runs = false, queue?: QueueView): string[][] =>
  threadsOf({ lines: msgs, queue, file: "a.pdf", isRunning: runs }).flatMap((t) =>
    t.asked.map((a) => [t.spot.thread, a.ask, a.state, a.answer, a.note]),
  );

test("test_the_answer_of_a_question_is_what_the_agent_says_last_in_its_turn", () => {
  const first = [
    ask("1", "why?", spot("A")),
    trace("text", "I look at page 5."),
    trace("tool_use", "read_pdf", { tool: "read_pdf", call: "x" }),
    trace("text", "of a helper", { parent: "p" }),
    trace("delta", "hm", { input: { thinking: true } }),
  ];
  assert.deepEqual(rows(first, true), [["A", "why?", "works", "", ""]]);
  const answered = [...first, trace("text", "Because."), trace("text", "Really."), trace("result")];
  assert.deepEqual(rows(answered), [["A", "why?", "done", "Because.\n\nReally.", ""]]);

  const later = [
    ...answered,
    trace("text", "too late"),
    ask("2", "do it"),
    trace("text", "Done."),
    ask("3", "other file", spot("B", "b.pdf")),
    trace("text", "Elsewhere."),
    trace("result"),
    ask("4", "and this?", spot("A")),
    trace("text", "Also."),
    ask("5", "shorter", undefined, true),
    trace("text", "Yes."),
  ];
  assert.deepEqual(
    rows(later, true),
    [
      ["A", "why?", "done", "Because.\n\nReally.", ""],
      ["A", "and this?", "works", "Also.\n\nYes.", ""],
    ],
    "what the chat says in another turn, or about another file, is no answer here; a word to the turn that runs",
  );
});

test("test_a_question_without_an_answer_says_why_and_one_that_waits_is_shown", () => {
  assert.deepEqual(rows([ask("1", "why?", spot("A")), said("no budget is left")]), [
    ["A", "why?", "done", "", "no budget is left"],
  ]);
  const back = [ask("1", "n?", spot("A")), trace("text", "Ten."), said("goes back to the agent")];
  assert.deepEqual(
    rows([...back, trace("text", "Nine.")])[0][3],
    "Nine.",
    "an answer sent back by the app and given again: the last one counts, and without another the first stands",
  );
  assert.deepEqual(rows(back)[0][3], "Ten.");
  const cards = [
    { id: "2", text: "next", images: 0, about: spot("A") },
    { id: "3", text: "a plain one", images: 0 },
  ];
  assert.deepEqual(rows([ask("1", "why?", spot("A"))], true, { cards, paused: null }), [
    ["A", "why?", "works", "", ""],
    ["A", "next", "queued", "", ""],
  ]);
});

test("test_words_are_found_across_lines_whatever_their_spaces_and_hyphens", () => {
  const piece = (y: number, text: string): Piece => ({
    x: 10,
    y,
    width: text.length * 10,
    height: 10,
    text,
    size: 10,
    flat: true,
  });
  const page = [piece(0, "the encoder-"), piece(12, "decoder attention"), piece(24, "ATTENTION")];
  const found = (words: string): number[][][] =>
    findIn(page, words).map((boxes) =>
      boxes.map((b) => [Math.round(b.x), b.y, Math.round(b.width)]),
    );
  assert.equal(found("Encoder-decoder attention").length, 1);
  assert.deepEqual(
    found("Encoder-decoder attention")[0].map((b) => b[1]),
    [0, 12],
  );
  assert.deepEqual(
    found("attention").map((b) => b[0][1]),
    [12, 24],
  );
  assert.deepEqual(found("attention")[1], [[10, 24, 90]]);
  assert.deepEqual([found("banana"), found("  ")], [[], []]);
});

test("test_what_a_part_is_called", () => {
  assert.equal(labelOf("Figure 1", "Figure 1: The model", 3), "Figure 1");
  assert.equal(labelOf("", "Short words.", 3), "Short words.");
  assert.equal(labelOf("", "x".repeat(90), 3), `${"x".repeat(60)}…`);
  assert.equal(labelOf("", "", 3), "Part of page 3");
});
