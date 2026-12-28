import assert from "node:assert/strict";
import { test } from "node:test";
import { areaOf, layoutWith, pointOf, type RawPoint, selects } from "../../ui/src/chart.ts";

const month = { _id: "x", type: "date", title: { text: "Month" } };
const revenue = { _id: "y", type: "linear", title: { text: "Revenue <b>(USD)</b>" } };
const at = (n: number, x: unknown, y: unknown, more: Partial<RawPoint> = {}): RawPoint => ({
  curveNumber: 0,
  pointNumber: n,
  x,
  y,
  fullData: { name: "Shop A" },
  xaxis: month,
  yaxis: revenue,
  ...more,
});

test("test_a_picked_point_is_said_with_its_values_and_its_place_in_the_data", () => {
  const cases: [RawPoint, string, string][] = [
    [
      at(3, "2026-04", 120, { customdata: ["row 41"] }),
      "Shop A · 2026-04 · 120",
      'the point "Shop A": Month = 2026-04, Revenue (USD) = 120; index 3 of trace 0, both counted from 0; customdata ["row 41"]',
    ],
    [
      at(0, "Hue", 50.1, {
        curveNumber: 2,
        label: "Hue", // a bar: Plotly gives it a label and a value too, and its axis a title nobody wrote
        value: 50.1,
        xaxis: { _id: "x2", title: { text: "Click to enter X axis title" } },
      }),
      "Shop A · Hue · 50.1",
      'the point "Shop A": x = Hue, Revenue (USD) = 50.1; index 0 of trace 2, both counted from 0',
    ],
    [
      { curveNumber: 1, pointNumber: 0, label: "Rent", value: 1200, percent: 0.3451 },
      "Rent · 1200 · 34.5%", // a trace nobody named goes without
      'the point "trace 1": slice = Rent, value = 1200, share = 34.5%; index 0 of trace 1, both counted from 0',
    ],
    [
      at(0, 10, 7, { pointNumbers: [1, 2, 3], xaxis: { _id: "x" }, yaxis: { _id: "y" } }), // a histogram's bar
      "Shop A · 10 · 7",
      'the point "Shop A": x = 10, y = 7; made of 3 values',
    ],
    [
      at(2, "a", 0, { z: 0.5, pointNumber: [1, 2] }), // a heat map's cell; a zero is a value
      "Shop A · a · 0 · 0.5",
      'the point "Shop A": Month = a, Revenue (USD) = 0, z = 0.5; index [1,2] of trace 0, both counted from 0',
    ],
  ];
  for (const [raw, label, words] of cases) {
    const p = pointOf(raw);
    assert.equal(p.label, label);
    assert.equal(p.words, words);
    assert.equal(p.pin === null, raw.xaxis === undefined);
  }
});

test("test_a_picked_area_says_its_sides_and_what_is_in_it", () => {
  assert.equal(areaOf(undefined), null); // the selection was cleared
  assert.equal(areaOf({ points: [], range: { x: [1, 2] } }), null);
  const points = Array.from({ length: 12 }, (_, i) =>
    at(i, `2026-${i + 1}`, i, i > 9 ? { fullData: { name: "Shop B" } } : {}),
  );
  const a = areaOf({
    points,
    range: { x: ["2026-01-01 06:51:54.4414", "2026-12"], y: [0.123456789, 11] },
  });
  assert.equal(a?.label, "An area with 12 points");
  assert.match(
    a?.words ?? "",
    /^an area, Month from 2026-01-01 06:51:54 to 2026-12, Revenue \(USD\) from 0\.123457 to 11, holding 12 points \("Shop A": 10, "Shop B": 2\): 2026-1, 0 \| .* \| …$/,
  );
  assert.deepEqual(a?.pin?.to, { x: "2026-12", y: 11 });
  assert.equal(areaOf({ points: points.slice(0, 1) })?.pin?.to, null); // a lasso has no sides: its first point is marked
});

test("test_the_marks_are_drawn_over_the_charts_own_and_leave_it_as_it_is", () => {
  const spec = {
    data: [{ type: "bar" }],
    layout: {
      title: { text: "T" },
      annotations: [{ text: "own" }],
      images: [{ source: "https://evil.example/x.png" }, { source: "data:image/png;base64,AA" }],
    },
  };
  const point = { xref: "x", yref: "y", x: "a", y: 1000, to: null, log: { x: false, y: true } };
  const box = { ...point, to: { x: "c", y: 10 } };
  const drawn = layoutWith(spec, [null, point, box], { dragmode: "select" });
  const labels = drawn.annotations as { text: string; y?: number }[];
  assert.deepEqual(
    labels.map((l) => [l.text, l.y]),
    [
      ["own", undefined],
      ["<b>2</b>", 3], // on a log axis a label stands at a power of ten
      ["<b>3</b>", 3],
    ],
  );
  const [shape] = drawn.shapes as { y0: number; y1: number }[];
  assert.deepEqual([shape.y0, shape.y1], [1000, 10]); // a box at the value itself
  assert.equal(drawn.dragmode, "select");
  assert.deepEqual(drawn.images, [{ source: "data:image/png;base64,AA" }]); // nothing is fetched to draw it
  assert.deepEqual(spec.layout.annotations, [{ text: "own" }]);
  assert.deepEqual(
    [[{}], [{ type: "pie" }], [{ type: "pie" }, { type: "bar" }], []].map((data) =>
      selects({ data }),
    ),
    [true, false, true, false],
  );
});
