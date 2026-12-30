import assert from "node:assert/strict";
import { test } from "node:test";
import { askText } from "../../ui/src/ask_text.ts";

test("test_what_is_asked_names_the_thing_its_marks_and_what_is_wanted", () => {
  const marks = [
    { where: "row 12, revenue: 120", text: " Why so low?\n" },
    { where: "row 13, revenue: empty", text: "" },
  ];
  assert.equal(
    askText("explain", "the table sales.csv", marks, "Row 1 is the first."),
    "Explain this in the table sales.csv:\n\n1. (row 12, revenue: 120) Why so low?\n" +
      "2. (row 13, revenue: empty)\n\nRow 1 is the first.",
  );
  assert.equal(askText("explain", "the table sales.csv", []), "Explain the table sales.csv.");
  assert.match(
    askText("problem", "the table sales.csv", marks),
    /^Something looks wrong in the table sales\.csv:\n\n1\. .*\n\nFind out where it goes wrong: in the data, in the calculation or in the drawing/s,
  );
  assert.equal(
    askText("change", "the figure x", [{ where: "", text: "Add a legend" }]),
    "My notes on the figure x:\n\n1. Add a legend",
  );
});
