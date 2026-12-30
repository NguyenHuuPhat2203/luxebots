import assert from "node:assert/strict";
import { test } from "node:test";
import { readNotebook } from "../../ui/src/notebook.ts";

const code = (outputs: unknown[], more: object = {}): object => ({
  cell_type: "code",
  source: ["import x\n", "x.run()"],
  outputs,
  ...more,
});

test("test_a_notebook_is_its_cells_with_the_best_form_of_each_output", () => {
  const rich = (data: Record<string, unknown>): object => ({ output_type: "display_data", data });
  const cells = readNotebook(
    JSON.stringify({
      cells: [
        { cell_type: "markdown", source: "# Loss" },
        code(
          [
            { output_type: "stream", text: ["one\n", "\u001b[31mtwo\u001b[0m"] },
            rich({ "text/plain": "<Figure>", "image/png": "QUJD\n" }),
            rich({ "text/html": "<table>", "text/plain": ["a  b\n", "1  2"] }),
            rich({
              "application/vnd.plotly.v1+json": { data: [{ y: [1] }] },
              "text/html": "<div>",
            }),
            rich({ "text/html": "<script>" }),
            { output_type: "error", ename: "KeyError", evalue: "'a'", traceback: [] },
          ],
          { execution_count: 7 },
        ),
        { cell_type: "raw", source: "r" },
        { source: 5 },
      ],
    }),
  );
  assert.deepEqual(
    cells,
    [
      { kind: "markdown", source: "# Loss", run: null, outputs: [] },
      {
        kind: "code",
        source: "import x\nx.run()",
        run: 7,
        outputs: [
          { kind: "text", text: "one\ntwo", failed: false },
          { kind: "image", src: "data:image/png;base64,QUJD" },
          { kind: "text", text: "a  b\n1  2", failed: false },
          { kind: "chart", spec: { data: [{ y: [1] }] } },
          { kind: "text", text: "KeyError: 'a'", failed: true },
        ],
      },
      { kind: "raw", source: "r", run: null, outputs: [] },
      { kind: "raw", source: "", run: null, outputs: [] },
    ],
    "nothing here can show it",
  );
  for (const text of ["", "[]", "null", "not json", '{"worksheets": []}'])
    assert.equal(readNotebook(text), null, text);
});
