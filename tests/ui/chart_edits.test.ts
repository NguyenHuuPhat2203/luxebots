import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChartSpec } from "../../ui/src/chart.ts";
import {
  axisNamed,
  changesOf,
  drawnAs,
  type Frame,
  farFrom,
  legendAt,
  lookOf,
  markAt,
  markColoured,
  markMoved,
  marksOf,
  markWritten,
  outline,
  recoloured,
  renamedTrace,
  slice,
  titled,
  titleOf,
  unmarked,
  withAxisRange,
  withAxisScale,
  withMark,
  withTraceHidden,
} from "../../ui/src/chart_edits.ts";

const SALES: ChartSpec = {
  data: [
    {
      name: "North",
      x: ["Jan", "Feb"],
      y: [32, 38],
      mode: "lines",
      hovertemplate: "region=North<br>%{y}",
    },
    { type: "bar", name: "South", x: ["Jan", "Feb"], y: [45, 43] },
  ],
  layout: {
    title: { text: "Revenue", x: 0.5 },
    xaxis: { title: "Month" },
    annotations: [{ text: "peak", x: 1, y: 38 }],
  },
};

const FRAME: Frame = {
  xref: "x",
  yref: "y",
  x: {
    valueAt: (pixel: number): number => pixel / 10,
    toPixel: (value: unknown): number => Number(value) * 10,
    log: false,
  },
  y: {
    valueAt: (pixel: number): number => (500 - pixel) / 10,
    toPixel: (value: unknown): number => 500 - Number(value) * 10,
    log: false,
  },
};

test("test_a_chart_is_changed_as_a_new_one_and_its_numbers_stay", () => {
  const before = structuredClone(SALES);
  let changed = titled(SALES, "By region\n2026");
  assert.deepEqual(changed.layout?.title, { text: "By region<br>2026", x: 0.5 });
  assert.equal(titleOf(changed), "By region\n2026");
  changed = axisNamed(changed, "xaxis", "Tháng");
  assert.deepEqual(
    changed.layout?.xaxis,
    { title: { text: "Tháng" } },
    "an old chart has its title as words",
  );
  changed = renamedTrace(changed, 0, "Miền Bắc");
  assert.equal(changed.data[0].hovertemplate, "region=Miền Bắc<br>%{y}");
  changed = recoloured(changed, 0, "#1b7f42");
  assert.deepEqual(
    [changed.data[0].marker, changed.data[0].line],
    [{ color: "#1b7f42" }, { color: "#1b7f42" }],
  );
  changed = withTraceHidden(changed, 1, true);
  assert.equal(changed.data[1].visible, "legendonly");
  changed = legendAt(changed, 0.1, 0.9);
  assert.deepEqual(SALES, before, "Undo has the old one");
  assert.deepEqual(
    changed.data.map((trace) => trace.y),
    SALES.data.map((trace) => trace.y),
  );
  assert.equal(
    changesOf(SALES, changed),
    [
      '- title: "By region\\n2026"',
      '- layout.xaxis.title: "Tháng"',
      '- trace "North" name: "Miền Bắc"',
      '- trace "North" colour: "#1b7f42"',
      '- trace "South": hidden (visible: legendonly)',
      "- layout.legend: moved to x 0.10, y 0.90",
    ].join("\n"),
  );
  assert.equal(changesOf(SALES, SALES), "");
  const stroke = [
    { x: 1, y: 1 },
    { x: 5, y: 5 },
  ];
  const drawn = withMark(withMark(SALES, "pen", stroke, FRAME).spec, "text", stroke, FRAME).spec;
  const said = changesOf(SALES, unmarked(drawn, { list: "annotations", i: 0 }));
  assert.match(
    said,
    /^- layout\.annotations, with these: \[\{"name":"note".*"text":"Note".*\}\]\n- layout\.annotations, without: \[\{"text":"peak".*\]$/,
  );
});

test("test_an_axis_has_its_ends_and_its_scale", () => {
  const limited = withAxisRange(SALES, "yaxis", [10, 100], false);
  assert.deepEqual(limited.layout?.yaxis, { range: [10, 100], autorange: false });
  assert.deepEqual(withAxisRange(limited, "yaxis", [10, 100], true).layout?.yaxis, {
    range: [1, 2],
    autorange: false,
  });
  assert.deepEqual(
    withAxisScale(limited, "yaxis", "log").layout?.yaxis,
    { type: "log" },
    "the old ends mean something else there",
  );
  assert.deepEqual(withAxisRange(limited, "yaxis", null, false).layout?.yaxis, {});
  const notes = [
    { text: "a", x: 1, y: 100, ax: 10, ay: 1000, axref: "x", ayref: "y" },
    { text: "b", x: 1, y: 100, ay: -30 },
    { text: "c", yref: "paper", y: 0.5 },
    { text: "d", yref: "y2", y: 100 },
  ];
  const log = withAxisScale({ data: [], layout: { annotations: notes } }, "yaxis", "log");
  assert.deepEqual(
    (log.layout as { annotations: Record<string, unknown>[] }).annotations.map((note) => [
      note.x,
      note.y,
      note.ax,
      note.ay,
    ]),
    [
      [1, 2, 10, 3],
      [1, 2, undefined, -30],
      [undefined, 0.5, undefined, undefined],
      [undefined, 100, undefined, undefined],
    ],
  );
  assert.deepEqual(withAxisScale(log, "yaxis", "linear").layout?.annotations, notes);
});

test("test_a_series_is_drawn_another_way_when_it_can_be", () => {
  assert.deepEqual([lookOf(SALES, 0), lookOf(SALES, 1)], ["line", "bar"]);
  const bars = drawnAs(SALES, 0, "bar", "#2472e0");
  assert.deepEqual([bars.data[0].type, bars.data[0].marker], ["bar", { color: "#2472e0" }]);
  assert.equal(drawnAs(bars, 0, "line", null).data[0].mode, "lines", "as it was");
  const dashed = drawnAs(SALES, 1, "dash", "#111111");
  assert.deepEqual(
    [lookOf(dashed, 1), dashed.data[1].line],
    ["dash", { color: "#111111", dash: "dash" }],
  );
  assert.equal(lookOf(drawnAs(SALES, 0, "points", null), 0), "points");
  const unstylable: Record<string, unknown>[] = [
    { type: "pie", values: [1] },
    { type: "heatmap", x: [1], y: [1] },
    { x: [1], y: [1], fill: "tozeroy" },
    { y: [1, 2] },
  ];
  for (const trace of unstylable)
    assert.equal(lookOf({ data: [trace] }, 0), null, JSON.stringify(trace));
  assert.deepEqual(
    slice({ data: [unstylable[0]] }, 0, 1, "#111111", ["#aaaaaa", "#bbbbbb", "#cccccc"]).data[0]
      .marker,
    {
      colors: ["#aaaaaa", "#111111", "#cccccc"],
    },
  );
});

test("test_marks_stand_on_the_values_and_move_with_the_mouse", () => {
  const start = { x: 100, y: 200 };
  const end = { x: 200, y: 100 };
  const near = (actual: { x: number; y: number }, wanted: { x: number; y: number }): void =>
    assert.ok(
      Math.hypot(actual.x - wanted.x, actual.y - wanted.y) < 1e-6,
      JSON.stringify([actual, wanted]),
    );
  for (const pen of ["arrow", "rect", "oval", "pen"] as const) {
    const { spec, mark } = withMark(SALES, pen, [start, end], FRAME);
    const line = outline(spec, mark, FRAME);
    assert.ok(farFrom(pen === "oval" ? { x: 150, y: 200 } : start, line) < 1, pen);
    assert.ok(farFrom({ x: 400, y: 400 }, line) > 200, pen);
    const moved = markMoved(spec, mark, { x: 30, y: -10 }, FRAME);
    outline(moved, mark, FRAME).forEach((point, i) => {
      near(point, { x: line[i].x + 30, y: line[i].y - 10 });
    });
    assert.deepEqual(marksOf(unmarked(spec, mark)), marksOf(SALES));
  }
  const arrow = withMark(SALES, "arrow", [start, end], FRAME);
  assert.deepEqual(arrow.mark, { list: "annotations", i: 1 }, "after the chart's own");
  const { x, y, ax: tailX, ay: tailY, axref } = markAt(arrow.spec, arrow.mark);
  assert.deepEqual(
    [x, y, tailX, tailY, axref],
    [20, 40, 10, 30, "x"],
    "its tail stays on the values too",
  );
  const paper = withMark(SALES, "arrow", [start, end], { ...FRAME, xref: "paper", yref: "paper" });
  assert.deepEqual(
    [markAt(paper.spec, paper.mark).ax, markAt(paper.spec, paper.mark).ay],
    [-100, 100],
  );
  near(outline(paper.spec, paper.mark, FRAME)[0], start);

  const { spec, mark } = withMark(SALES, "text", [start], FRAME);
  const said = markColoured(markWritten(spec, mark, "a\nb"), mark, "#1b7f42");
  assert.deepEqual(
    [markAt(said, mark).text, markAt(said, mark).font],
    ["a<br>b", { color: "#1b7f42", size: 16 }],
  );
  assert.deepEqual(marksOf({ ...SALES, layout: { ...SALES.layout, shapes: [{ type: "rect" }] } }), [
    { list: "annotations", i: 0 },
  ]);
});

test("test_a_mark_on_a_log_scale_or_a_time_axis_comes_back_where_it_was", () => {
  const log: Frame = { ...FRAME, y: { ...FRAME.y, log: true } };
  const time: Frame = {
    ...FRAME,
    x: {
      valueAt: (pixel: number): string =>
        new Date(pixel * 6e4).toISOString().slice(0, 19).replace("T", " "),
      toPixel: (value: unknown): number => Date.parse(`${String(value).replace(" ", "T")}Z`) / 6e4,
      log: false,
    },
  };
  for (const frame of [log, time])
    for (const pen of ["arrow", "rect", "pen"] as const) {
      const stroke = [
        { x: 100, y: 480 },
        { x: 140, y: 470 },
        { x: 200, y: 460 },
      ];
      const { spec, mark } = withMark(SALES, pen, stroke, frame);
      const line = outline(markMoved(spec, mark, { x: 5, y: 5 }, frame), mark, frame);
      assert.ok(
        farFrom({ x: 205, y: 465 }, line) < 0.01,
        `${pen} ${JSON.stringify(markAt(spec, mark))}`,
      );
    }
});
