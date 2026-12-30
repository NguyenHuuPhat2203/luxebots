import assert from "node:assert/strict";
import { test } from "node:test";
import {
  added,
  edgeAt,
  edgesOf,
  type Flow,
  filled,
  fillOf,
  joined,
  named,
  readFlow,
  rewired,
  without,
  writeFlow,
} from "../../ui/src/mermaid_flowchart.ts";

const ORDER = `%% how an order goes
flowchart TD
  A[Order received] --> B{"In stock?"}
  B -->|yes| C(Pack & ship)
  B -- no --> D[["Buy (again)"]]
  D -.-> C;
`;
const read = (source: string): Flow => {
  const f = readFlow(source);
  assert.ok(f, source);
  return f;
};
/** `f` written and read again, as its boxes and arrows. */
const say = (f: Flow) => {
  const g = read(writeFlow(f));
  return [
    [...g.nodes.values()].map((n) => `${n.id}${n.open}${n.text}${n.close}`),
    edgesOf(g).map((e) => `${e.from} ${e.link}${e.text && `|${e.text}|`} ${e.to}`),
  ];
};
const BOXES = ["A[Order received]", "B{In stock?}", "C(Pack & ship)", "D[[Buy (again)]]"];
const ARROWS = ["A --> B", "B -->|yes| C", "B -->|no| D", "D -.-> C"];

test("test_a_flowchart_is_read_and_written_again_as_the_same_boxes_and_arrows", () => {
  assert.deepEqual(say(read(ORDER)), [BOXES, ARROWS]);
  assert.match(
    writeFlow(read(ORDER)),
    /^%% how an order goes\nflowchart TD\n {2}A\["Order received"\] --> B/,
  );
  // many in a line, every shape, and arrows of every kind
  const cases: [string, string[], string[]][] = [
    [
      "a & b --> c --> d",
      ["a", "b", "c", "d"].map((x) => x + x),
      ["a --> c", "b --> c", "c --> d"],
    ],
    ["a((one)) ==> b([two])", ["a((one))", "b([two])"], ["a ==> b"]],
    ["a[/in/] --- b[(db)] ~~~ c>flag]", ["a[/in/]", "b[(db)]", "c>flag]"], ["a --- b", "b ~~~ c"]],
    [
      "a == so ==> b -. or .-> c <--> d",
      ["a", "b", "c", "d"].map((x) => x + x),
      ["a ==>|so| b", "b -.->|or| c", "c <--> d"],
    ],
    [
      'my-node.1["say #quot;hi#quot;"] --x b --o c',
      ['my-node.1[say "hi"]', "bb", "cc"],
      ["my-node.1 --x b", "b --o c"],
    ],
    ["a{{six}}\nb(((ring)))", ["a{{six}}", "b(((ring)))"], []],
    ["Đơn_hàng[Nhận đơn] --> kho", ["Đơn_hàng[Nhận đơn]", "khokho"], ["Đơn_hàng --> kho"]],
  ];
  for (const [line, boxes, arrows] of cases)
    assert.deepEqual(say(read(`graph LR\n${line}`)), [boxes, arrows], line);
});

test("test_what_is_not_understood_is_left_to_be_changed_as_text", () => {
  for (const source of [
    "classDiagram\n A <|-- B",
    "sequenceDiagram\n A->>B: hi",
    "flowchart TD\n A --> B\n linkStyle 0 stroke:red",
    "flowchart TD\n click A callback",
    "flowchart TD\n A@{ shape: rect }",
    "flowchart TD\n A e1@--> B",
    "flowchart TD\n A[never closed",
    "flowchart TD\n A -->",
    "flowchart TD\n subgraph one\n A",
    "flowchart TD\n A --> B\n end",
    "",
  ])
    assert.equal(readFlow(source), null, source);
});

test("test_a_box_is_named_coloured_added_joined_and_taken_out", () => {
  const f = read(ORDER);
  assert.deepEqual(say(named(f, "B", 'Is it "here"?'))[0][1], 'B{Is it "here"?}');
  assert.deepEqual(say(named(read("graph TD\n a --> b"), "b", "Two\nlines"))[0], [
    "aa",
    "b[Two<br>lines]",
  ]);
  const { flow, id } = added(f, "D", "New step");
  assert.deepEqual(say(flow), [
    [...BOXES, "n1[New step]"],
    [...ARROWS, "D --> n1"],
  ]);
  assert.equal(added(flow, null, "x").id, "n2");
  assert.deepEqual(say(added(f, null, "Alone").flow), [[...BOXES, "n1[Alone]"], ARROWS]);
  assert.deepEqual(say(joined(flow, id, "A"))[1].at(-1), "n1 --> A");

  assert.deepEqual(say(rewired(f, 1, { text: "" }))[1][1], "B --> C");
  assert.deepEqual(say(rewired(f, 0, { from: "B", to: "A" }))[1][0], "B --> A");
  const cut = say(rewired(f, 0, null));
  assert.deepEqual([[...cut[0]].sort(), cut[1]], [[...BOXES].sort(), ARROWS.slice(1)]); // the boxes stay
  assert.deepEqual(say(without(f, "B")), [
    ["A[Order received]", "C(Pack & ship)", "D[[Buy (again)]]"],
    ["D -.-> C"],
  ]);
  assert.deepEqual(say(without(read("graph TD\n a --> a"), "a")), [[], []]);

  const red = filled(filled(f, "A", "#00ff00"), "A", "#fbe3dc");
  assert.equal(fillOf(read(writeFlow(red)), "A"), "#fbe3dc");
  assert.equal(writeFlow(red).match(/^ *style/gm)?.length, 1);
  const own = read(
    "graph TD\n a --> b\n style a,b fill:#111,stroke:#222\n style b stroke-width:4px,fill:#333\n class a,b big",
  );
  assert.deepEqual([fillOf(own, "a"), fillOf(own, "b")], ["#111", "#333"]);
  assert.match(writeFlow(filled(own, "b", "#444")), /style b fill:#444,stroke-width:4px/);
  assert.doesNotMatch(writeFlow(without(own, "b")), /\bb\b/); // a style of a box that is gone would draw it again
});

test("test_the_boxes_of_a_group_stay_in_it", () => {
  const source =
    "flowchart LR\n subgraph shop [The shop]\n direction TB\n A --> B\n end\n B --> C\n shop --> D\n";
  const f = read(source);
  const lines = (g: Flow) =>
    writeFlow(g)
      .split("\n")
      .map((l) => l.trim());
  assert.deepEqual(lines(f).slice(1, 5), [
    "subgraph shop [The shop]",
    "direction TB",
    "A --> B",
    "end",
  ]);
  const cut = lines(rewired(f, 0, null));
  assert.deepEqual(cut.slice(3, 6), ["A", "B", "end"]);
  assert.ok(
    !lines(rewired(f, 2, null))
      .slice(4)
      .includes("shop"),
  ); // a group is no box
});

test("test_an_arrow_of_the_picture_is_found_in_the_words", () => {
  const f = read("graph TD\n A --> B\n A --> C\n A --> B\n A_B --> C");
  // Mermaid counts on over all arrows, and may draw them in another order
  assert.deepEqual(
    edgeAt(f, ["L_A_B_2", "L_A_C_0", "L_A_B_0", "L_A_B_C_0", "L_X_Y_0"]),
    [2, 1, 0, 3, -1],
  );
});
