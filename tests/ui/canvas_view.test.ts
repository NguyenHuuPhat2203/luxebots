import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMessage, FigureVersion } from "../../src/core/wire.ts";
import { entriesOf, foldSteps } from "../../ui/src/blocks.ts";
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

const figure = (id: number, chat: string | null, of: string): FigureVersion => ({
  id,
  chat,
  figureKey: of,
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
    figure(5, "web:1", "loss.png"),
    figure(4, null, "home"),
    figure(3, "web:2", "loss.png"),
    figure(2, "web:1", "flow"),
    figure(1, "web:1", "loss.png"),
  ];
  const ids = (chat: string | null): FigureVersion["id"][][] =>
    stacks(all, chat).map((stack) => stack.versions.map((version) => version.id));
  assert.deepEqual(
    ids("web:1"),
    [[1, 5], [4], [2]],
    "the one that changed last first, its versions oldest first",
  );
  assert.deepEqual(ids("web:2"), [[4], [3]], "a figure of no chat is in each");
  assert.deepEqual(ids(null), [[1, 5], [4], [3], [2]]);
  assert.equal(stacks(all, "web:1")[0].last.id, 5);
});

test("test_a_picture_zooms_about_the_pointer_and_never_leaves_its_box", () => {
  const picture: Size = { width: 1000, height: 500 };
  const box: Size = { width: 500, height: 400 };
  const near = (
    actual: { x: number; y: number } | null,
    wanted: { x: number; y: number },
  ): void => {
    assert.ok(
      actual && Math.hypot(actual.x - wanted.x, actual.y - wanted.y) < 1e-6,
      `${JSON.stringify(actual)} is not ${JSON.stringify(wanted)}`,
    );
  };
  near(toBox({ x: 0.5, y: 0.5 }, WHOLE, picture, box), { x: 250, y: 200 });
  near(toBox({ x: 0, y: 0 }, WHOLE, picture, box), { x: 15, y: 82.5 });
  assert.equal(toSpot({ x: 5, y: 200 }, WHOLE, picture, box), null, "beside the picture");
  const pointer = { x: 340, y: 230 };
  const spot = toSpot(pointer, WHOLE, picture, box);
  const close = zoomed(WHOLE, 3, picture, box, pointer);
  assert.equal(close.zoom, 3);
  near(toSpot(pointer, close, picture, box), spot ?? { x: 0, y: 0 });
  near(toBox(spot ?? { x: 0, y: 0 }, close, picture, box), pointer);
  const same = zoomed(close, 1 / 3, picture, box, pointer);
  near(same.center, WHOLE.center);
  assert.equal(zoomed(WHOLE, 0.1, picture, box).zoom, 1, "no smaller than all of it");
  assert.equal(zoomed(WHOLE, 1e6, picture, box).zoom, 40);
  const moved = panned(close, { x: 20, y: -10 }, picture, box);
  near(toBox(spot ?? { x: 0, y: 0 }, moved, picture, box), {
    x: pointer.x + 20,
    y: pointer.y - 10,
  });
  near(panned(close, { x: 1e5, y: -1e5 }, picture, box).center, { x: 0, y: 1 });
  const look: Look = { zoom: 4, center: { x: 0.2, y: 0.9 } };
  near(toBox(look.center, look, { width: 320, height: 900 }, box), { x: 250, y: 200 });
});

test("test_the_notes_say_where_they_stand_and_a_shown_figure_stands_alone_in_the_chat", () => {
  const notes = [
    { id: "a", spot: { x: 0.254, y: 0.5 }, text: " Thicker line\n" },
    { id: "b", spot: null, text: "Add a legend" },
  ];
  assert.equal(
    notesText(figure(1, "web:1", "out/loss.png"), 2, notes),
    "My notes on the figure out/loss.png, version 2:\n\n" +
      "1. (25% from the left, 50% from the top) Thicker line\n2. Add a legend",
  );
  assert.match(
    notesText(figure(1, "web:1", "The flow"), 1, notes),
    /^My notes on the figure "The flow", version 1:/,
  );
  assert.match(
    notesText(figure(1, "web:1", "a.png"), null, notes),
    /^My notes on the picture a\.png:/,
  );
  const pick = { label: "Revenue · 120", words: 'the point "Revenue": y = 120', pin: null };
  assert.equal(
    notesText(
      { ...figure(1, "web:1", "sales.json"), script: "plot.py", data: ["sales.csv", "D:/fx.csv"] },
      1,
      [{ id: "a", spot: null, pick, text: "" }],
      "explain",
    ),
    "Explain this in the figure sales.json, version 1:\n\n" +
      '1. (the point "Revenue": y = 120)\n\nThe figure was made by plot.py from sales.csv, D:/fx.csv.',
  );

  const byHand = {
    ...figure(1, "web:1", "Flow"),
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
  const drawn = (list: Item[]): string[] =>
    foldSteps(entriesOf(list, false)).map((entry) => ("type" in entry ? entry.type : "run"));
  const reads = (call: string): Item[] => [
    trace("tool_use", "Read", call),
    trace("tool_result", "Read", call),
  ];
  const read = reads("1");
  const show = (answer: string): Item[] => [
    trace("tool_use", "show_figure", "2"),
    trace("tool_result", "show_figure", "2", answer),
  ];
  const ok = 'on the Canvas: "Loss", version 1 (0a1b.svg)';
  assert.equal(shownBy(ok), "/api/canvas/0a1b.svg");
  assert.equal(shownBy("error: title is empty"), null);
  assert.deepEqual(drawn([...read, ...show(ok), ...reads("3")]), ["steps", "block", "steps"]);
  assert.deepEqual(
    drawn([...read, ...show("error: title is empty")]),
    ["steps"],
    "refused: a step like any other",
  );

  const says = (message: ChannelMessage): boolean => touchesCanvas(message);
  assert.equal(says(show(ok)[1] as ChannelMessage), true);
  assert.equal(says(read[1] as ChannelMessage), false);
  assert.equal(says({ type: "turn", channel: "web:1", running: false, ended: "done" }), true);
  assert.equal(says({ type: "turn", channel: "web:1", running: true }), false);
});
