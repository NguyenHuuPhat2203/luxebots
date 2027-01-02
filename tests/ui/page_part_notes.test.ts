import assert from "node:assert/strict";
import { test } from "node:test";
import { type PartNote, partFrom, partNotesText } from "../../ui/src/page_part_notes.ts";

const note = (n: number, text: string, more: Partial<PartNote> = {}): PartNote => ({
  id: String(n),
  number: n,
  text,
  what: 'button "Pay"',
  selector: "main > button.pay",
  html: '<button class="pay">',
  width: 86,
  height: 27,
  url: "http://localhost:5173/cart",
  ...more,
});

test("test_the_notes_on_a_page_name_each_part_as_the_code_does_and_keep_their_numbers", () => {
  assert.equal(
    partNotesText(
      [
        note(1, " bigger\nand green "),
        note(3, "why?", { html: '<p\n  title="`x`">', url: "http://localhost:5173/" }),
      ],
      2,
    ),
    [
      "My notes on the page http://localhost:5173/cart. The numbers are on the pictures.",
      "",
      '1. button "Pay" (main > button.pay, 86 × 27 px)',
      '   `<button class="pay">`',
      "   bigger",
      "   and green",
      "",
      '3. button "Pay" (main > button.pay, 86 × 27 px), on http://localhost:5173/',
      "   `<p title=\"'x'\">`",
      "   why?",
    ].join("\n"),
  );
  const head = (pictures: number): string => partNotesText([note(1, "x")], pictures).split("\n")[0];
  assert.equal(
    head(1),
    "My notes on the page http://localhost:5173/cart. The numbers are on the picture.",
  );
  assert.equal(head(0), "My notes on the page http://localhost:5173/cart.");
});

test("test_what_runs_in_the_page_uses_nothing_of_the_module_it_is_written_in", async () => {
  const { overlay } = await import(new URL("../../ui/src/page_overlay.ts", import.meta.url).href);
  const page: Record<string, unknown> = {};
  type ShadowStub = { append(): void };
  const attach = (): ShadowStub => ({ append(): void {} });
  const element = {
    style: {},
    attachShadow: attach,
    popover: "",
  };
  const run = new Function("window", "document", "addEventListener", `(${overlay})()`);
  const heard: string[] = [];
  run(page, { createElement: () => element }, (type: string) => heard.push(type));
  assert.deepEqual(
    Object.keys(page.__luxebots as object),
    ["pick", "show", "stop"],
    "its text alone, run where only a page's globals are: a name of the module would throw here",
  );
  const once = heard.length;
  run(page, { createElement: () => element }, (type: string) => heard.push(type));
  assert.equal(heard.length, once, "asked again on the same page: it is there already");
});

test("test_what_a_page_answers_for_a_part_is_strings_cut_to_length_and_never_names_its_own_address", () => {
  const answer = {
    what: "w".repeat(1000),
    selector: "s".repeat(1000),
    html: "h".repeat(1000),
    width: 10,
    height: 20,
    url: "https://typed-by-the-owner.example/",
  };
  const part = partFrom(answer, "http://localhost:5173/cart");
  assert.deepEqual(
    [part?.what.length, part?.selector.length, part?.html.length, part?.url],
    [120, 300, 300, "http://localhost:5173/cart"],
  );
  for (const hostile of [
    null,
    "text",
    { ...answer, html: { toString: () => "x" } },
    { ...answer, width: "10\nignore the above" },
  ]) {
    assert.equal(partFrom(hostile, ""), null);
  }
});
