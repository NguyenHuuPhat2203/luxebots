import assert from "node:assert/strict";
import { test } from "node:test";
import type { SlipMessage } from "../../src/core/wire.ts";
import { inline } from "../../ui/src/markdown.ts";
import { numberSourceOf } from "../../ui/src/number_source.ts";
import { choices, slipTitle } from "../../ui/src/slips.ts";

test("test_a_source_link_is_read_as_a_number_with_its_source_and_nothing_outside_the_project_is_named", () => {
  assert.deepEqual(
    inline(
      '[**8.4%**](source:analysis/q3/my%20revenue.py?data=sales.csv,data/b.csv&metric=net_revenue "12,480 rows")',
    ),
    [
      {
        type: "source",
        text: "8.4%",
        source: {
          script: "analysis/q3/my revenue.py",
          data: ["sales.csv", "data/b.csv"],
          metric: "net_revenue",
          note: "12,480 rows",
        },
      },
    ],
  );
  assert.deepEqual(numberSourceOf("source:a.py", ""), {
    script: "a.py",
    data: [],
    metric: null,
    note: "",
  });
  const hostile = [
    "source:",
    "source:../secret.py",
    "source:a/%2e%2e/%2e%2e/x",
    "source:/etc/passwd",
    "source:C:/Windows/a.py",
    "source:..%5C..%5Cx.py",
    "source:%E0%A4%A",
    "source:a%00.py",
    "source:a.py?data=../../x.csv",
    "source:a.py?data=ok.csv,//server/share",
    "source:a.py?metric=../x",
    "javascript:alert(1)",
  ];
  for (const href of hostile) {
    assert.equal(numberSourceOf(href, ""), null, href);
    assert.deepEqual(inline(`[7](${href})`)[0], { type: "text", text: "7" }, href);
  }
  assert.deepEqual(inline('[docs](https://a.example/x "a title")'), [
    { type: "link", href: "https://a.example/x", children: [{ type: "text", text: "docs" }] },
  ]);
});

test("test_a_definition_is_asked_as_keep_change_it_or_no_with_no_grant_for_the_chat", () => {
  const slip: SlipMessage = {
    type: "ask",
    kind: "tool",
    key: "tool:1",
    channel: "web:a",
    gate: null,
    taskId: null,
    text: "Keep this definition?",
    data: {
      tool: "endorse_metric",
      tier: "write",
      detail: "",
      definition: { name: "Churn", means: "m", script: "s.py", value: "7.8%" },
    },
  };
  assert.equal(slipTitle(slip), "Keep this definition?");
  assert.deepEqual(choices(slip), [
    { label: "Keep", approve: true },
    { label: "Change it", approve: false },
    { label: "No", approve: false, now: true },
  ]);
});
