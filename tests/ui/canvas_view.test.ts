import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMessage, FigureVersion } from "../../src/core/wire.ts";
import { entries, folded } from "../../ui/src/blocks.ts";
import {
  type Look,
  notesText,
  panned,
  type Size,
  shownBy,
  stacks,
  toBox,
  toSpot,
  touchesCanvas,
  WHOLE,
  zoomed,
} from "../../ui/src/canvas_view.ts";
import type { Item } from "../../ui/src/feed.ts";

const fig = (id: number, chat: string | null, of: string): FigureVersion => ({
  id,
  chat,
  of,
  title: of,
  file: of.includes(".") ? of : null,
  kind: "image",
  script: null,
  data: [],
  url: `/api/canvas/${id}.png`,
  hand: null,
  drawn: null,
  at: id,
});

test("test_the_versions_of_a_figure_are_one_stack_and_another_chats_figure_of_the_same_name_is_not_among_them", () => {
  const all = [
    fig(5, "web:1", "loss.png"),
    fig(4, null, "home"),
    fig(3, "web:2", "loss.png"),
    fig(2, "web:1", "flow"),
    fig(1, "web:1", "loss.png"),
  ];
  const ids = (chat: string | null) => stacks(all, chat).map((s) => s.versions.map((v) => v.id));
  assert.deepEqual(ids("web:1"), [[1, 5], [4], [2]]); // the one that changed last first, its versions oldest first
  assert.deepEqual(ids("web:2"), [[4], [3]]); // a figure of no chat is in each
  assert.deepEqual(ids(null), [[1, 5], [4], [3], [2]]);
  assert.equal(stacks(all, "web:1")[0].last.id, 5);
});

test("test_a_picture_zooms_about_the_pointer_and_never_leaves_its_box", () => {
  const pic: Size = { w: 1000, h: 500 };
  const box: Size = { w: 500, h: 400 };
  const near = (a: { x: number; y: number } | null, b: { x: number; y: number }) => {
    assert.ok(
      a && Math.hypot(a.x - b.x, a.y - b.y) < 1e-6,
      `${JSON.stringify(a)} is not ${JSON.stringify(b)}`,
    );
  };
  near(toBox({ x: 0.5, y: 0.5 }, WHOLE, pic, box), { x: 250, y: 200 });
  near(toBox({ x: 0, y: 0 }, WHOLE, pic, box), { x: 15, y: 82.5 }); // all of it, with a margin
  assert.equal(toSpot({ x: 5, y: 200 }, WHOLE, pic, box), null); // beside the picture
  const p = { x: 340, y: 230 };
  const spot = toSpot(p, WHOLE, pic, box);
  const close = zoomed(WHOLE, 3, pic, box, p);
  assert.equal(close.zoom, 3);
  near(toSpot(p, close, pic, box), spot ?? { x: 0, y: 0 }); // what was under the pointer still is
  near(toBox(spot ?? { x: 0, y: 0 }, close, pic, box), p);
  const same = zoomed(close, 1 / 3, pic, box, p);
  near(same.at, WHOLE.at);
  assert.equal(zoomed(WHOLE, 0.1, pic, box).zoom, 1); // no smaller than all of it
  assert.equal(zoomed(WHOLE, 1e6, pic, box).zoom, 40);
  const moved = panned(close, { x: 20, y: -10 }, pic, box);
  near(toBox(spot ?? { x: 0, y: 0 }, moved, pic, box), { x: p.x + 20, y: p.y - 10 });
  near(panned(close, { x: 1e5, y: -1e5 }, pic, box).at, { x: 0, y: 1 }); // an edge stops in the middle
  // another picture of another size shows the same part under the same look
  const look: Look = { zoom: 4, at: { x: 0.2, y: 0.9 } };
  near(toBox(look.at, look, { w: 320, h: 900 }, box), { x: 250, y: 200 });
});

test("test_the_notes_say_where_they_stand_and_a_shown_figure_stands_alone_in_the_chat", () => {
  const notes = [
    { id: "a", at: { x: 0.254, y: 0.5 }, text: " Thicker line\n" },
    { id: "b", at: null, text: "Add a legend" },
  ];
  assert.equal(
    notesText(fig(1, "web:1", "out/loss.png"), 2, notes),
    "My notes on the figure out/loss.png, version 2:\n\n" +
      "1. (25% from the left, 50% from the top) Thicker line\n2. Add a legend",
  );
  assert.match(
    notesText(fig(1, "web:1", "The flow"), 1, notes),
    /^My notes on the figure "The flow", version 1:/,
  );
  assert.match(
    notesText(fig(1, "web:1", "a.png"), null, notes),
    /^My notes on the picture a\.png:/,
  ); // a file, not a figure
  // what it was made from goes with the question: the agent asked may not be the one that made it
  const pick = { label: "Revenue · 120", words: 'the point "Revenue": y = 120', pin: null };
  assert.equal(
    notesText(
      { ...fig(1, "web:1", "sales.json"), script: "plot.py", data: ["sales.csv", "D:/fx.csv"] },
      1,
      [{ id: "a", at: null, pick, text: "" }],
      "explain",
    ),
    "Explain this in the figure sales.json, version 1:\n\n" +
      '1. (the point "Revenue": y = 120)\n\nThe figure was made by plot.py from sales.csv, D:/fx.csv.',
  );

  // what the human changed by hand goes along: an agent would draw it away
  const byHand = {
    ...fig(1, "web:1", "Flow"),
    kind: "diagram" as const,
    hand: "flowchart TD\n A --> B",
  };
  assert.match(
    notesText(byHand, 2, notes),
    /legend\n\nI changed this version by hand: keep my changes\.$/,
  );

  const trace = (
    kind: "tool_use" | "tool_result",
    tool: string,
    call: string,
    text = "",
  ): Item => ({
    type: "trace",
    channel: "web:1",
    role: "software-engineer",
    kind,
    text,
    tool,
    call,
  });
  const drawn = (list: Item[]) =>
    folded(entries(list, false)).map((e) => ("type" in e ? e.type : "run"));
  const reads = (call: string) => [
    trace("tool_use", "Read", call),
    trace("tool_result", "Read", call),
  ];
  const read = reads("1");
  const show = (answer: string) => [
    trace("tool_use", "show_figure", "2"),
    trace("tool_result", "show_figure", "2", answer),
  ];
  const ok = 'on the Canvas: "Loss", version 1 (0a1b.svg)';
  assert.equal(shownBy(ok), "/api/canvas/0a1b.svg");
  assert.equal(shownBy("error: title is empty"), null);
  assert.deepEqual(drawn([...read, ...show(ok), ...reads("3")]), ["steps", "block", "steps"]);
  assert.deepEqual(drawn([...read, ...show("error: title is empty")]), ["steps"]); // refused: a step like any other

  const says = (m: ChannelMessage) => touchesCanvas(m);
  assert.equal(says(show(ok)[1] as ChannelMessage), true);
  assert.equal(says(read[1] as ChannelMessage), false);
  assert.equal(says({ type: "turn", channel: "web:1", running: false, ended: "done" }), true);
  assert.equal(says({ type: "turn", channel: "web:1", running: true }), false);
});
