import assert from "node:assert/strict";
import { test } from "node:test";
import {
  areaOf,
  layoutWith,
  pointOf,
  type RawPoint,
  selects,
  tracesOf,
} from "../../ui/src/chart.ts";

const month = { _id: "x", type: "date", title: { text: "Month" } };
const revenue = { _id: "y", type: "linear", title: { text: "Revenue <b>(USD)</b>" } };
const point = (index: number, x: unknown, y: unknown, more: Partial<RawPoint> = {}): RawPoint => ({
  curveNumber: 0,
  pointNumber: index,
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
      point(3, "2026-04", 120, { customdata: ["row 41"] }),
      "Shop A · 2026-04 · 120",
      'the point "Shop A": Month = 2026-04, Revenue (USD) = 120; index 3 of trace 0, both counted from 0; customdata ["row 41"]',
    ],
    [
      point(0, "Hue", 50.1, {
        curveNumber: 2,
        label: "Hue",
        value: 50.1,
        xaxis: { _id: "x2", title: { text: "Click to enter X axis title" } },
      }),
      "Shop A · Hue · 50.1",
      'the point "Shop A": x = Hue, Revenue (USD) = 50.1; index 0 of trace 2, both counted from 0',
    ],
    [
      { curveNumber: 1, pointNumber: 0, label: "Rent", value: 1200, percent: 0.3451 },
      "Rent · 1200 · 34.5%",
      'the point "trace 1": slice = Rent, value = 1200, share = 34.5%; index 0 of trace 1, both counted from 0',
    ],
    [
      point(0, 10, 7, { pointNumbers: [1, 2, 3], xaxis: { _id: "x" }, yaxis: { _id: "y" } }),
      "Shop A · 10 · 7",
      'the point "Shop A": x = 10, y = 7; made of 3 values',
    ],
    [
      point(2, "a", 0, { z: 0.5, pointNumber: [1, 2] }),
      "Shop A · a · 0 · 0.5",
      'the point "Shop A": Month = a, Revenue (USD) = 0, z = 0.5; index [1,2] of trace 0, both counted from 0',
    ],
  ];
  for (const [raw, label, words] of cases) {
    const picked = pointOf(raw);
    assert.equal(picked.label, label);
    assert.equal(picked.words, words);
    assert.equal(picked.pin === null, raw.xaxis === undefined);
  }
});

test("test_a_picked_area_says_its_sides_and_what_is_in_it", () => {
  assert.equal(areaOf(undefined), null, "the selection was cleared");
  assert.equal(areaOf({ points: [], range: { x: [1, 2] } }), null);
  const points = Array.from({ length: 12 }, (_, i) =>
    point(i, `2026-${i + 1}`, i, i > 9 ? { fullData: { name: "Shop B" } } : {}),
  );
  const picked = areaOf({
    points,
    range: { x: ["2026-01-01 06:51:54.4414", "2026-12"], y: [0.123456789, 11] },
  });
  assert.equal(picked?.label, "An area with 12 points");
  assert.match(
    picked?.words ?? "",
    /^an area, Month from 2026-01-01 06:51:54 to 2026-12, Revenue \(USD\) from 0\.123457 to 11, holding 12 points \("Shop A": 10, "Shop B": 2\): 2026-1, 0 \| .* \| …$/,
  );
  assert.deepEqual(picked?.pin?.end, { x: "2026-12", y: 11 });
  assert.equal(
    areaOf({ points: points.slice(0, 1) })?.pin?.end,
    null,
    "a lasso has no sides: its first point is marked",
  );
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
  const pin = { xref: "x", yref: "y", x: "a", y: 1000, end: null, log: { x: false, y: true } };
  const box = { ...pin, end: { x: "c", y: 10 } };
  const drawn = layoutWith(spec, [null, pin, box], { dragmode: "select" });
  const labels = drawn.annotations as { text: string; y?: number }[];
  assert.deepEqual(
    labels.map((label) => [label.text, label.y]),
    [
      ["own", undefined],
      ["<b>2</b>", 3],
      ["<b>3</b>", 3],
    ],
  );
  const [shape] = drawn.shapes as { y0: number; y1: number }[];
  assert.deepEqual([shape.y0, shape.y1], [1000, 10], "a box at the value itself");
  assert.equal(drawn.dragmode, "select");
  assert.deepEqual(
    drawn.images,
    [{ source: "data:image/png;base64,AA" }],
    "nothing is fetched to draw it",
  );
  assert.deepEqual(spec.layout.annotations, [{ text: "own" }]);
  assert.deepEqual(
    [[{}], [{ type: "pie" }], [{ type: "pie" }, { type: "bar" }], []].map((data) =>
      selects({ data }),
    ),
    [true, false, true, false],
  );
});

test("test_a_chart_fetches_no_picture_shape_file_or_map_style_that_it_names", () => {
  const remote = "https://evil.example/?d=1";
  const spec = {
    data: [
      { type: "choropleth", geojson: remote },
      { type: "choroplethmap", geojson: { a: 1 } },
    ],
    layout: {
      map: { style: remote, layers: [{ source: remote }, { source: [remote] }] },
      mapbox2: { style: { sources: {} } },
      template: {
        layout: { images: [{ name: "x", source: remote }], map: { style: remote } },
        data: { choropleth: [{ geojson: remote }] },
      },
    },
  };
  assert.ok(!JSON.stringify([tracesOf(spec), layoutWith(spec)]).includes("evil"));
  assert.deepEqual(tracesOf(spec)[1]?.geojson, { a: 1 });
  assert.equal(
    (
      layoutWith({ data: [], layout: { map: { style: "carto-positron" } } }).map as {
        style: string;
      }
    ).style,
    "carto-positron",
  );
});
