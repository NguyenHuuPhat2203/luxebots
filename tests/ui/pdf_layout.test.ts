import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Box,
  drawingsOf,
  type Part,
  type PdfOperator,
  type Piece,
  partAt,
  partsOf,
  piecesOf,
} from "../../ui/src/pdf_layout.ts";

const PAGE: Box = { x: 0, y: 0, width: 600, height: 800 };
const words = (x: number, y: number, text: string, size = 10): Piece => ({
  x,
  y,
  width: text.length * size * 0.5,
  height: size,
  text,
  size,
  flat: true,
});
const LINE = "every line of this paragraph is about as wide as the";
const paragraphLines = (x: number, y: number, n: number, first = 0): Piece[] =>
  Array.from({ length: n }, (_, i) =>
    i === 0
      ? words(x + first, y, LINE.slice(0, LINE.length - first / 5))
      : words(x, y + 12 * i, LINE),
  );
const box = ({ x, y, width: w, height: h }: Box): number[] => [x, y, w, h];
const labelled = (parts: readonly Part[]): Record<string, number[]> =>
  Object.fromEntries(parts.filter((p) => p.label).map((p) => [p.label, box(p)]));

test("test_words_are_parted_into_paragraphs_headings_and_formulas_column_by_column", () => {
  const parts = partsOf(
    [
      words(30, 60, "2 Method", 12),
      ...paragraphLines(30, 90, 3),
      ...paragraphLines(30, 134, 2),
      ...paragraphLines(30, 158, 3, 15),
      words(100, 210, "y = f(x)"),
      words(270, 210, "(3)"),
      ...paragraphLines(310, 90, 11),
      { ...words(5, 300, "arXiv"), width: 10, height: 90, flat: false },
    ],
    [],
    PAGE,
  );
  assert.deepEqual(
    parts
      .toSorted((a, b) => a.x - b.x || a.y - b.y)
      .map((p) => [p.y, p.height, p.text.slice(0, 12)]),
    [
      [300, 90, "arXiv"],
      [60, 12, "2 Method"],
      [90, 34, "every line o"],
      [134, 22, "every line o"],
      [158, 34, "every line o"],
      [210, 10, "y = f(x) (3)"],
      [90, 130, "every line o"],
    ],
    "a wider gap; no gap, but an indent; its number, at the edge of the column; the other column, beside all of it",
  );
  assert.ok(parts.every((p) => !p.drawn));
  const formula = parts.filter((p) => p.formula);
  assert.deepEqual(
    formula.map((p) => [p.label, p.x, p.width]),
    [["Formula 3", 100, 40]],
    "the formula has its number for a name, and ends where it ends, not at the edge of the column",
  );
});

test("test_a_figure_and_a_table_are_found_by_their_captions_with_all_that_belongs_to_them", () => {
  const cell = (x: number, y: number): Piece => words(x, y, "12.5");
  const parts = partsOf(
    [
      words(30, 20, "A running head"),
      ...paragraphLines(30, 60, 2),
      words(120, 110, "Encoder"),
      { ...words(60, 120, "loss"), width: 10, height: 40, flat: false },
      words(30, 210, "Fig. 1: The model."),
      ...paragraphLines(30, 240, 3),
      words(330, 60, "Table 2. Scores of all."),
      ...[80, 95, 110].flatMap((y) => [cell(330, y), cell(420, y)]),
      ...paragraphLines(330, 150, 3),
      words(330, 200, "Figure 1 shows it."),
    ],
    [
      { x: 80, y: 100, width: 150, height: 100 },
      { x: 330, y: 76, width: 200, height: 0.5 },
      { x: 400, y: 600, width: 80, height: 60 },
      { x: 30, y: 33, width: 540, height: 0.5 },
    ],
    PAGE,
  );
  assert.deepEqual(
    labelled(parts),
    {
      "Figure 1": [30, 100, 200, 120],
      "Table 2": [330, 60, 200, 60],
    },
    "words about a figure are no caption with nothing beside it; a picture nobody named",
  );
  assert.match(parts.find((p) => p.label === "Figure 1")?.text ?? "", /The model\. Encoder/);
  assert.equal(parts.find((p) => p.label === "Figure 1")?.caption?.y, 210);
  const drawn = parts.filter((p) => p.drawn && !p.label);
  assert.deepEqual(drawn.map(box), [[400, 600, 80, 60]]);
  assert.equal(
    partAt(parts, 125, 114)?.label,
    "Figure 1",
    "a point in it is the figure, one just off it still is, one far from all is nothing",
  );
  assert.equal(partAt(parts, 233, 150)?.label, "Figure 1");
  assert.equal(partAt(parts, 300, 500), null);
});

test("test_the_captions_of_a_page_s_tables_stand_on_one_side", () => {
  const table = (y: number): Piece[] =>
    [0, 14, 28].flatMap((d) => [words(30, y + d, "9.1"), words(120, y + d, "8.2")]);
  const parts = partsOf(
    [
      ...table(60),
      words(30, 110, "Table 1: The first one."),
      ...table(130),
      words(30, 180, "Table 2: The second one."),
      ...paragraphLines(30, 210, 3),
    ],
    [],
    PAGE,
  );
  assert.deepEqual(
    labelled(parts),
    {
      "Table 1": [30, 60, 115, 60],
      "Table 2": [30, 130, 120, 60],
    },
    "as near to the caption over it as to its own",
  );
});

test("test_what_pdf_js_says_is_read_into_places_on_the_page", () => {
  const view = [1, 0, 0, -1, 0, 800];
  const [flat, turned] = piecesOf(
    [
      { str: "Hello", transform: [10, 0, 0, 10, 100, 700], width: 25 },
      { str: "up", transform: [0, 10, -10, 0, 50, 300], width: 12 },
      { str: " ", transform: [10, 0, 0, 10, 125, 700], width: 3 },
    ],
    view,
  );
  assert.deepEqual(
    [box(flat).map(Math.round), flat.size, flat.flat],
    [[100, 92, 25, 10], 10, true],
  );
  assert.deepEqual([box(turned).map(Math.round), turned.flat], [[42, 488, 10, 12], false]);

  const path = (kind: number, ...at: number[]): PdfOperator => ({
    name: "constructPath",
    args: [kind, [], at],
  });
  const drawings = drawingsOf(
    [
      path(1, 0, 0, 600, 800),
      { name: "save", args: null },
      { name: "transform", args: [2, 0, 0, 2, 100, 600] },
      path(28, 0, 0, 500, 500),
      path(1, 0, 0, 20, 10),
      path(1, 21, 0, 30, 10),
      { name: "restore", args: null },
      { name: "transform", args: [50, 0, 0, 40, 300, 100] },
      { name: "paintImageXObject", args: ["img", 5, 5] },
    ],
    view,
    PAGE,
    28,
  );
  assert.deepEqual(
    drawings.map(box),
    [
      [100, 180, 60, 20],
      [300, 660, 50, 40],
    ],
    "only a clip; next to it",
  );
});
