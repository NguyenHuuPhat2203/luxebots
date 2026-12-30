import assert from "node:assert/strict";
import { test } from "node:test";
import type { Box, Part, Piece } from "../../ui/src/pdf_layout.ts";
import {
  choiceOf,
  inOrder,
  lettersOf,
  marksOf,
  type PdfPick,
  type Sheet,
  startAt,
  under,
  whereSaid,
  wordAt,
  wordsOf,
} from "../../ui/src/pdf_words.ts";

const run = (x: number, y: number, w: number, text: string, more: Partial<Piece> = {}): Piece => ({
  ...{ x, y, w, h: 10, text, size: 10, flat: true, font: "f" },
  ...more,
});
const part = (b: number[], more: Partial<Part> = {}): Part => ({
  ...{ x: b[0], y: b[1], w: b[2], h: b[3], text: "", label: "", drawn: false },
  ...more,
});
const box = ({ x, y, w, h }: Box) => [x, y, w, h].map(Math.round);
/** Every letter is 5 wide, "i" 2, "ffi" 6. */
const letters = new Map([
  ["f", new Map([..."abcdefghjklmnopqrstuvwxyz=-1."].map((c) => [c, 0.5]))],
]);
letters.get("f")?.set("i", 0.2).set("ffi", 0.6);

// a paragraph of two lines, a figure with its caption, and a formula
const PARTS = [
  part([10, 100, 100, 10], { label: "Formula 1", formula: true, text: "y = f x" }),
  part([10, 10, 200, 22], { text: "one two atten-tion all" }),
  part([10, 300, 5, 10], { text: "7" }), // the page's number
  part([10, 40, 200, 50], {
    label: "Figure 1",
    drawn: true,
    text: "Figure 1. big box",
    caption: part([10, 80, 200, 10]),
  }),
];
const SHEET: Sheet = {
  parts: PARTS,
  words: wordsOf(
    [
      run(10, 10, 95, "one two atten-"),
      run(10, 22, 40, "tion all"),
      run(10, 80, 45, "big model"),
      run(60, 50, 15, "box"), // a word in the drawing
      run(10, 100, 45, "y = f x"),
      run(10, 300, 5, "7"),
    ],
    PARTS,
    letters,
  ),
};
const NEXT: Sheet = {
  parts: [part([10, 10, 100, 10], { text: "next page" })],
  words: wordsOf([run(10, 10, 45, "next page")], [part([10, 10, 100, 10])], letters),
};
const sheets = new Map([
  [1, SHEET],
  [2, NEXT],
]);
const words = (pick: PdfPick | null) => (pick ? choiceOf(sheets, pick)?.text : null);

test("test_the_words_of_a_line_stand_where_their_letters_are_wide", () => {
  const [glyphs, more] = [
    [{ unicode: "a", width: 500 }, -250, { unicode: "ﬃ", width: 600 }],
    [{ unicode: "b", width: 700 }],
  ];
  const read = lettersOf([
    { name: "setFont", args: ["f", 10] },
    { name: "save", args: null },
    { name: "setFont", args: ["g", 10] },
    { name: "showText", args: [more] },
    { name: "restore", args: null },
    { name: "showText", args: [glyphs] },
  ]);
  assert.deepEqual(
    [...(read.get("f") ?? [])],
    [
      ["a", 0.5],
      ["ffi", 0.6],
    ],
  );
  assert.equal(read.get("g")?.get("b"), 0.7);

  const at = (pieces: Piece[]) =>
    wordsOf(pieces, [part([0, 0, 500, 40])], letters).map((w) => [w.text, ...box(w), w.row]);
  // the room left over is between the words, whatever the line was stretched to; "ffi" is one letter
  assert.deepEqual(at([run(10, 10, 60, "iii office a")]), [
    ["iii", 10, 10, 6, 10, 0],
    ["office", 30, 10, 21, 10, 0],
    ["a", 65, 10, 5, 10, 0],
  ]);
  // an index is of its word and its line; a fraction's small letters are of the line too
  assert.deepEqual(
    at([
      run(10, 10, 5, "d"),
      run(15, 15, 4, "k", { size: 6, h: 6 }),
      run(25, 10, 10, "of"),
      run(40, 6, 4, "1", { size: 6, h: 6 }),
      run(10, 24, 15, "end"),
    ]),
    [
      ["dk", 10, 6, 9, 15, 0],
      ["of", 25, 6, 10, 15, 0],
      ["1", 40, 6, 4, 15, 0],
      ["end", 10, 24, 15, 10, 1],
    ],
  );
});

test("test_a_point_takes_a_word_or_its_paragraph_and_a_figure_or_a_formula_whole", () => {
  const at = (x: number, y: number, whole = false) => under(SHEET, 1, x, y, whole);
  assert.equal(words(at(12, 14)), "one");
  assert.equal(words(at(12, 21)), "one"); // between two lines
  const all = at(12, 14, true);
  assert.equal(words(all), "one two attention all"); // the word cut at the end of a line is one
  assert.deepEqual(
    marksOf(sheets, all as PdfPick).map((m) => box(m.box)),
    [
      [10, 10, 95, 10],
      [10, 22, 40, 10],
    ],
  );
  for (const whole of [false, true]) {
    assert.deepEqual(at(62, 55, whole), { page: 1, part: 3 }); // a word in a drawing is the drawing's
    assert.deepEqual(at(12, 105, whole), { page: 1, part: 0 });
    assert.equal(at(400, 400, whole), null);
  }
  assert.equal(words(at(12, 85)), "big"); // under a figure its caption's words are words
  assert.deepEqual(at(12, 85, true), { page: 1, part: 3 });
  assert.deepEqual(choiceOf(sheets, { page: 1, part: 3 }), {
    page: 1,
    box: { x: 10, y: 40, w: 200, h: 50 },
    marks: null,
    label: "Figure 1",
    text: "Figure 1. big box",
    around: "",
    picture: { x: 10, y: 40, w: 200, h: 50 },
  });
});

test("test_a_drag_takes_the_words_between_two_points_either_way_and_over_pages", () => {
  const drag = (a: [number, number, number], b: [number, number, number]) => {
    const [from, to] = [a, b].map(([page, x, y]) => ({
      page,
      i: wordAt(sheets.get(page)?.words ?? [], x, y),
    }));
    return choiceOf(sheets, inOrder(from, to));
  };
  const some = drag([1, 40, 27], [1, 45, 14]); // up and back
  assert.equal(some?.text, "two attention all");
  assert.equal(some?.around, "one two atten-tion all"); // the paragraph, as it is not all of it
  assert.deepEqual(some && box(some.picture), [10, 10, 200, 22]);
  assert.equal(drag([1, 12, 14], [1, 500, 27])?.around, "");

  const over = drag([1, 12, 105], [2, 12, 14]);
  assert.deepEqual(
    over?.marks?.map((m) => [m.page, ...box(m.box)]),
    [
      [1, 10, 100, 100, 10], // a formula it touches is covered whole
      [2, 10, 10, 20, 10],
    ],
  );
  assert.equal(over?.text, "y = f x next");
  assert.equal(drag([1, 12, 105], [1, 40, 105])?.label, "Formula 1"); // words of one formula are the formula

  // where a drag begins on words: on or beside a line, not in a drawing or on an empty spot
  const begins = (x: number, y: number) => startAt(SHEET, x, y) >= 0;
  assert.deepEqual(
    [
      begins(12, 21),
      begins(2, 14),
      begins(62, 55),
      begins(150, 60),
      begins(400, 14),
      begins(12, 500),
    ],
    [true, true, true, false, false, false],
  );
});

test("test_words_an_answer_quotes_are_found_on_their_page", () => {
  const found = (said: string) => words(whereSaid(SHEET, 1, said));
  assert.equal(found("Two attention"), "two attention"); // over the line the word was cut at
  assert.equal(found("…two attention all."), "two attention all");
  assert.equal(found("two … attention all"), "attention all"); // the longest stretch without a gap
  assert.equal(found("two ideas"), null);
  assert.equal(found("..."), null);
});
