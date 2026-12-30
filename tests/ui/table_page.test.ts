import assert from "node:assert/strict";
import { test } from "node:test";
import { inline } from "../../ui/src/markdown.ts";
import { numericColumns, pageOf, resolveRelative } from "../../ui/src/table_page.ts";

test("test_a_column_of_numbers_is_told_from_text_and_a_row_from_its_page", () => {
  const rows = [
    ["1", "a", "", "1,200.5", "12%", "2026-01-01"],
    ["-2.5e3", "2", "", ".5", "", "3"],
  ];
  assert.deepEqual(numericColumns([..."abcdef"], rows), [true, false, false, true, true, false]);
  for (const [row, total, first] of [
    [1, 950, 0],
    [100, 950, 0],
    [101, 950, 100],
    [9999, 950, 900],
    [-3, 950, 0],
    [Number.NaN, 950, 0],
    [5, 0, 0],
  ])
    assert.equal(pageOf(row, total), first, `${row} of ${total}`);
});

test("test_a_reports_picture_is_a_file_beside_it_and_never_one_of_the_web_or_outside", () => {
  for (const [src, expected] of [
    ["loss.plotly.json", "analysis/q1/loss.plotly.json"],
    ["./a/my%20plot.png", "analysis/q1/a/my plot.png"],
    ["../../logo.png", "logo.png"],
    ["../../../secret.png", null],
    ["https://evil.example/x.png", null],
    ["//evil.example/x.png", null],
    ["C:\\x.png", null],
    ["data:image/png;base64,AA", null],
    ["100%.png", "analysis/q1/100%.png"],
  ] as const)
    assert.equal(resolveRelative("analysis/q1/report.md", src), expected, src);
  assert.deepEqual(inline('See ![Loss *by* epoch](loss.png "t") and ![no'), [
    { type: "text", text: "See " },
    { type: "image", src: "loss.png", alt: "Loss by epoch" },
    { type: "text", text: " and ![no" },
  ]);
});
