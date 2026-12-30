import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChartSpec } from "../../ui/src/chart.ts";
import {
  axisNamed,
  changesOf,
  drawnAs,
  type Frame,
  farFrom,
  hidden,
  legendAt,
  lookOf,
  markAt,
  markColoured,
  marked,
  markMoved,
  marksOf,
  markWritten,
  outline,
  ranged,
  recoloured,
  renamedTrace,
  scaled,
  slice,
  titled,
  titleOf,
  unmarked,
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

/** Ten pixels to one of the axis; y grows upwards. */
const FRAME: Frame = {
  xref: "x",
  yref: "y",
  x: { at: (px) => px / 10, px: (v) => Number(v) * 10, log: false },
  y: { at: (px) => (500 - px) / 10, px: (v) => 500 - Number(v) * 10, log: false },
};

test("test_a_chart_is_changed_as_a_new_one_and_its_numbers_stay", () => {
  const before = structuredClone(SALES);
  let s = titled(SALES, "By region\n2026");
  assert.deepEqual(s.layout?.title, { text: "By region<br>2026", x: 0.5 });
  assert.equal(titleOf(s), "By region\n2026");
  s = axisNamed(s, "xaxis", "Tháng");
  assert.deepEqual(s.layout?.xaxis, { title: { text: "Tháng" } }); // an old chart has its title as words
  s = renamedTrace(s, 0, "Miền Bắc");
  assert.equal(s.data[0].hovertemplate, "region=Miền Bắc<br>%{y}");
  s = recoloured(s, 0, "#1b7f42");
  assert.deepEqual(
    [s.data[0].marker, s.data[0].line],
    [{ color: "#1b7f42" }, { color: "#1b7f42" }],
  );
  s = hidden(s, 1, true);
  assert.equal(s.data[1].visible, "legendonly");
  s = legendAt(s, 0.1, 0.9);
  assert.deepEqual(SALES, before); // Undo has the old one
  assert.deepEqual(
    s.data.map((t) => t.y),
    SALES.data.map((t) => t.y),
  );
  assert.equal(
    changesOf(SALES, s),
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
  const at = [
    { x: 1, y: 1 },
    { x: 5, y: 5 },
  ];
  const drawn = marked(marked(SALES, "pen", at, FRAME).spec, "text", at, FRAME).spec;
  const said = changesOf(SALES, unmarked(drawn, { list: "annotations", i: 0 }));
  assert.match(
    said,
    /^- layout\.annotations, with these: \[\{"name":"note".*"text":"Note".*\}\]\n- layout\.annotations, without: \[\{"text":"peak".*\]$/,
  );
});

test("test_an_axis_has_its_ends_and_its_scale", () => {
  const s = ranged(SALES, "yaxis", [10, 100], false);
  assert.deepEqual(s.layout?.yaxis, { range: [10, 100], autorange: false });
  assert.deepEqual(ranged(s, "yaxis", [10, 100], true).layout?.yaxis, {
    range: [1, 2],
    autorange: false,
  });
  assert.deepEqual(scaled(s, "yaxis", "log").layout?.yaxis, { type: "log" }); // the old ends mean something else there
  assert.deepEqual(ranged(s, "yaxis", null, false).layout?.yaxis, {});
  // words and arrows stay on their values, there and back; those on another axis are left
  const notes = [
    { text: "a", x: 1, y: 100, ax: 10, ay: 1000, axref: "x", ayref: "y" },
    { text: "b", x: 1, y: 100, ay: -30 },
    { text: "c", yref: "paper", y: 0.5 },
    { text: "d", yref: "y2", y: 100 },
  ];
  const log = scaled({ data: [], layout: { annotations: notes } }, "yaxis", "log");
  assert.deepEqual(
    (log.layout as { annotations: Record<string, unknown>[] }).annotations.map((m) => [
      m.x,
      m.y,
      m.ax,
      m.ay,
    ]),
    [
      [1, 2, 10, 3],
      [1, 2, undefined, -30],
      [undefined, 0.5, undefined, undefined],
      [undefined, 100, undefined, undefined],
    ],
  );
  assert.deepEqual(scaled(log, "yaxis", "linear").layout?.annotations, notes);
});

test("test_a_series_is_drawn_another_way_when_it_can_be", () => {
  assert.deepEqual([lookOf(SALES, 0), lookOf(SALES, 1)], ["line", "bar"]);
  const bars = drawnAs(SALES, 0, "bar", "#2472e0");
  assert.deepEqual([bars.data[0].type, bars.data[0].marker], ["bar", { color: "#2472e0" }]);
  assert.equal(drawnAs(bars, 0, "line", null).data[0].mode, "lines"); // as it was
  const dashed = drawnAs(SALES, 1, "dash", "#111111");
  assert.deepEqual(
    [lookOf(dashed, 1), dashed.data[1].line],
    ["dash", { color: "#111111", dash: "dash" }],
  );
  assert.equal(lookOf(drawnAs(SALES, 0, "points", null), 0), "points");
  const no: Record<string, unknown>[] = [
    { type: "pie", values: [1] },
    { type: "heatmap", x: [1], y: [1] },
    { x: [1], y: [1], fill: "tozeroy" },
    { y: [1, 2] },
  ];
  for (const t of no) assert.equal(lookOf({ data: [t] }, 0), null, JSON.stringify(t));
  assert.deepEqual(
    slice({ data: [no[0]] }, 0, 1, "#111111", ["#aaaaaa", "#bbbbbb", "#cccccc"]).data[0].marker,
    {
      colors: ["#aaaaaa", "#111111", "#cccccc"], // the others keep theirs
    },
  );
});

test("test_marks_stand_on_the_values_and_move_with_the_mouse", () => {
  const from = { x: 100, y: 200 };
  const to = { x: 200, y: 100 };
  const near = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-6, JSON.stringify([a, b]));
  for (const pen of ["arrow", "rect", "oval", "pen"] as const) {
    const { spec, mark } = marked(SALES, pen, [from, to], FRAME);
    const line = outline(spec, mark, FRAME);
    assert.ok(farFrom(pen === "oval" ? { x: 150, y: 200 } : from, line) < 1, pen);
    assert.ok(farFrom({ x: 400, y: 400 }, line) > 200, pen);
    const moved = markMoved(spec, mark, { x: 30, y: -10 }, FRAME);
    outline(moved, mark, FRAME).forEach((p, i) => {
      near(p, { x: line[i].x + 30, y: line[i].y - 10 });
    });
    assert.deepEqual(marksOf(unmarked(spec, mark)), marksOf(SALES));
  }
  const arrow = marked(SALES, "arrow", [from, to], FRAME);
  assert.deepEqual(arrow.mark, { list: "annotations", i: 1 }); // after the chart's own
  const { x, y, ax, ay, axref } = markAt(arrow.spec, arrow.mark);
  assert.deepEqual([x, y, ax, ay, axref], [20, 40, 10, 30, "x"]); // its tail stays on the values too
  const paper = marked(SALES, "arrow", [from, to], { ...FRAME, xref: "paper", yref: "paper" });
  assert.deepEqual(
    [markAt(paper.spec, paper.mark).ax, markAt(paper.spec, paper.mark).ay],
    [-100, 100],
  );
  near(outline(paper.spec, paper.mark, FRAME)[0], from);

  const { spec, mark } = marked(SALES, "text", [from], FRAME);
  const said = markColoured(markWritten(spec, mark, "a\nb"), mark, "#1b7f42");
  assert.deepEqual(
    [markAt(said, mark).text, markAt(said, mark).font],
    ["a<br>b", { color: "#1b7f42", size: 16 }],
  );
  // the agent's own words can be moved, its shapes are left alone
  assert.deepEqual(marksOf({ ...SALES, layout: { ...SALES.layout, shapes: [{ type: "rect" }] } }), [
    { list: "annotations", i: 0 },
  ]);
});

test("test_a_mark_on_a_log_scale_or_a_time_axis_comes_back_where_it_was", () => {
  const log: Frame = { ...FRAME, y: { ...FRAME.y, log: true } };
  const time: Frame = {
    ...FRAME,
    x: {
      at: (px) => new Date(px * 6e4).toISOString().slice(0, 19).replace("T", " "),
      px: (v) => Date.parse(`${String(v).replace(" ", "T")}Z`) / 6e4,
      log: false,
    },
  };
  for (const f of [log, time])
    for (const pen of ["arrow", "rect", "pen"] as const) {
      const at = [
        { x: 100, y: 480 },
        { x: 140, y: 470 },
        { x: 200, y: 460 },
      ];
      const { spec, mark } = marked(SALES, pen, at, f);
      const line = outline(markMoved(spec, mark, { x: 5, y: 5 }, f), mark, f);
      assert.ok(
        farFrom({ x: 205, y: 465 }, line) < 0.01,
        `${pen} ${JSON.stringify(markAt(spec, mark))}`,
      );
    }
});
