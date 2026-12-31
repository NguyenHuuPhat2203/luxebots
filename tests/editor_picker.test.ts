import assert from "node:assert/strict";
import { test } from "node:test";
import type { SlipMessage, SpecData } from "../src/core/wire.ts";
import { answered, asPicked, slipQuestion } from "../src/server/editor/picker.ts";
import { freshHome } from "./support/helpers.ts";

const SPEC_SLIP: SlipMessage = {
  type: "ask",
  kind: "gate",
  key: "gate:spec:",
  channel: "f1",
  gate: "spec",
  text: "slip",
  taskId: null,
  data: {
    title: "t",
    questions: [
      { question: "Which db?", options: ["sqlite", "postgres"], recommended: 1 },
      { question: "Which port?", options: ["80", "8080"], recommended: 0 },
    ],
  },
};
const picker = (answers: unknown): string => JSON.stringify({ answers });

test("test_the_picker_gets_the_spec_questions_and_its_reply_reads_as_an_answer_or_nothing", () => {
  {
    freshHome();
    const { questions } = slipQuestion(SPEC_SLIP);
    assert.deepEqual(
      questions.map((q) => q.header),
      ["f1 · Q1", "f1 · Q2", "f1 · spec"],
    );
    assert.deepEqual(questions[0].options, [
      { label: "sqlite" },
      { label: "postgres", recommended: true },
    ]);
    assert.deepEqual(questions[2].options, [{ label: "Approve" }, { label: "Reject" }]);
    assert.equal(questions[2].allowFreeformInput, false);
    assert.equal(slipQuestion({ ...SPEC_SLIP, gate: "plan" }).questions.length, 1);
    assert.equal(slipQuestion({ ...SPEC_SLIP, data: null }).questions.length, 1);
    const rejecting = slipQuestion({ ...SPEC_SLIP, rejecting: true }).questions;
    assert.deepEqual(
      rejecting.map((q) => q.header),
      ["f1 · spec · what to change"],
    );
  }
  {
    freshHome();
    const gate = (selected: unknown, freeText: unknown): string =>
      picker({ "f1 · spec": { selected, freeText } });
    const got = asPicked(gate(["Approve"], ""), SPEC_SLIP);
    assert.deepEqual([got?.choice, got?.why], ["Approve", ""]);
    assert.equal(asPicked(gate(["Reject", "Approve"], ""), SPEC_SLIP)?.choice, null);
    assert.equal(asPicked(gate([], "go ahead"), SPEC_SLIP)?.choice, null);
    assert.equal(asPicked(gate([], "  go ahead \n"), SPEC_SLIP)?.why, "go ahead");
    const why = picker({
      "f1 · spec · what to change": { selected: [], freeText: " fewer tests " },
    });
    assert.equal(asPicked(why, { ...SPEC_SLIP, rejecting: true })?.why, "fewer tests");
    assert.equal(asPicked(why, SPEC_SLIP), null);
    for (const bad of [
      "not json",
      "null",
      "7",
      '"x"',
      "{}",
      '{"answers":null}',
      '{"answers":"x"}',
      picker({}),
      picker({ "f1 · spec": null }),
      picker({ "f1 · spec": "Approve" }),
      picker({ "f1 · spec": { selected: ["Approve"] } }),
      picker({ "f1 · spec": { freeText: "" } }),
      gate(["Approve"], 7),
    ]) {
      assert.equal(asPicked(bad, SPEC_SLIP), null, bad);
    }
  }
  {
    freshHome();
    const pick = (answers: Record<string, unknown>): SpecData | null => {
      const got = asPicked(
        picker({ "f1 · spec": { selected: ["Approve"], freeText: "" }, ...answers }),
        SPEC_SLIP,
      );
      return got && answered(SPEC_SLIP, got);
    };
    const spec = pick({
      "f1 · Q1": { selected: ["sqlite"], freeText: "" },
      "f1 · Q2": { selected: [], freeText: "9090" },
    });
    assert.deepEqual(
      spec?.questions?.map((q) => q.answer),
      ["sqlite", "9090"],
    );
    assert.equal(spec?.title, "t");
    assert.equal(
      pick({ "f1 · Q1": { selected: ["sqlite"], freeText: "other" } })?.questions?.[0].answer,
      "sqlite",
    );
    assert.equal(pick({ "f1 · Q1": { selected: "sqlite", freeText: 5 } }), null);
    assert.equal(pick({}), null);
    assert.equal(pick({ "f1 · Q1": { selected: [], freeText: "" } }), null);
  }
});

test("test_a_long_call_is_shown_whole_below_a_question_that_says_how_much_it_hides", () => {
  const command = `echo ${"x".repeat(300)} && rm -rf build`;
  const [asked] = slipQuestion({
    type: "ask",
    kind: "tool",
    key: "tool:1",
    channel: "web:a",
    gate: null,
    taskId: null,
    text: `Allow Bash?\n${command}`,
    data: { tool: "Bash", tier: "exec", detail: command },
  }).questions;
  assert.equal(asked.question.length, 200);
  assert.match(asked.question, /the rest is hidden here: \d{3} characters in all\]$/);
  assert.equal(asked.message, `\`\`\`\nAllow Bash?\n${command}\n\`\`\``);
});
