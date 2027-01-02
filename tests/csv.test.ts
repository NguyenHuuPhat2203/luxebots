import assert from "node:assert/strict";
import { test } from "node:test";
import { CsvReader, separatorOf } from "../src/std/csv.ts";

const read = (pieces: string[], separator: string = ","): string[][] => {
  const rows: string[][] = [];
  const reader = new CsvReader(separator, (row: string[]): void => {
    rows.push(row);
  });
  for (const piece of pieces) reader.push(piece);
  reader.finish();
  return rows;
};

test("test_rows_are_read_as_rfc_4180_writes_them_however_the_text_is_cut", () => {
  const cases: [string, string[][]][] = [
    [
      "a,b\n1,2\n",
      [
        ["a", "b"],
        ["1", "2"],
      ],
    ],
    [
      "a,b\r\n1,2",
      [
        ["a", "b"],
        ["1", "2"],
      ],
    ],
    ['"x, y","say ""hi""","two\nlines"\n', [["x, y", 'say "hi"', "two\nlines"]]],
    ['"","""",a"b\n', [["", '"', 'a"b']]],
    [
      ",\n\n\r\n,,\n",
      [
        ["", ""],
        ["", "", ""],
      ],
    ],
    ['""\n', [[""]]],
    ["", []],
  ];
  for (const [text, rows] of cases) {
    assert.deepEqual(read([text]), rows, JSON.stringify(text));
    assert.deepEqual(read([...text]), rows, `${JSON.stringify(text)}, one character at a time`);
  }
});

test("test_the_separator_is_what_the_first_line_holds_most_of_outside_quotes", () => {
  for (const [text, separator] of [
    ["a,b;c,d\n", ","],
    ["a;b;c\n1,5;2,5;3\n", ";"],
    ['"x,y,z"\tb\n', "\t"],
    ["a|b\n", "|"],
    ["alone\n1,2\n", ","],
  ])
    assert.equal(separatorOf(text), separator, JSON.stringify(text));
});
