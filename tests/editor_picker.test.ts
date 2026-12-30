import assert from "node:assert/strict";
import { test } from "node:test";
import type { SlipMessage } from "../src/core/wire.ts";
import { answered, asPicked, slipQuestion } from "../src/server/editor/picker.ts";
import { freshHome } from "./support/lobby_kit.ts";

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
const picker = (answers: unknown) => JSON.stringify({ answers });

test("test_the_picker_gets_the_spec_questions_and_its_reply_reads_as_an_answer_or_nothing", () => {
  {
    // the picker gets the spec questions with the recommended option and then the gate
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
    // a gate that is not the spec's asks no question of the spec's; a slip with no spec asks none
    assert.equal(slipQuestion({ ...SPEC_SLIP, gate: "plan" }).questions.length, 1);
    assert.equal(slipQuestion({ ...SPEC_SLIP, data: null }).questions.length, 1);
    const rejecting = slipQuestion({ ...SPEC_SLIP, rejecting: true }).questions;
    assert.deepEqual(
      rejecting.map((q) => q.header),
      ["f1 · spec · what to change"],
    );
  }
  {
    // the pickers reply reads as a choice a reason and answers or as nothing
    freshHome();
    const gate = (selected: unknown, freeText: unknown) =>
      picker({ "f1 · spec": { selected, freeText } });
    const got = asPicked(gate(["Approve"], ""), SPEC_SLIP);
    assert.deepEqual([got?.choice, got?.why], ["Approve", ""]);
    assert.equal(asPicked(gate(["Reject", "Approve"], ""), SPEC_SLIP)?.choice, null); // two picks decide nothing
    assert.equal(asPicked(gate([], "go ahead"), SPEC_SLIP)?.choice, null); // free text is the auto-reply
    assert.equal(asPicked(gate([], "  go ahead \n"), SPEC_SLIP)?.why, "go ahead");
    const why = picker({
      "f1 · spec · what to change": { selected: [], freeText: " fewer tests " },
    });
    assert.equal(asPicked(why, { ...SPEC_SLIP, rejecting: true })?.why, "fewer tests");
    assert.equal(asPicked(why, SPEC_SLIP), null); // the rejection's reply is not the gate's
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
      picker({ "f1 · spec": { selected: ["Approve"] } }), // no freeText: a skip
      picker({ "f1 · spec": { freeText: "" } }), // no selected
      gate(["Approve"], 7), // free text that is no text
    ]) {
      assert.equal(asPicked(bad, SPEC_SLIP), null, bad);
    }
  }
  {
    // the humans picks become the answers of the specs open questions
    freshHome();
    const pick = (answers: Record<string, unknown>) => {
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
    assert.equal(spec?.title, "t"); // the rest of the spec goes through
    // an option beats the free text; a picker's answer that is no text counts as no answer
    assert.equal(
      pick({ "f1 · Q1": { selected: ["sqlite"], freeText: "other" } })?.questions?.[0].answer,
      "sqlite",
    );
    assert.equal(pick({ "f1 · Q1": { selected: "sqlite", freeText: 5 } }), null);
    assert.equal(pick({}), null); // nothing picked: the recommended answers stand
    assert.equal(pick({ "f1 · Q1": { selected: [], freeText: "" } }), null);
  }
});
