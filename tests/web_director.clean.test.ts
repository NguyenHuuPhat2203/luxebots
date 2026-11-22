import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMsg } from "../src/wire.ts";
import { type Cue, Director } from "../web/src/office/director.ts";
import type { Trace } from "../web/src/types.ts";

const SE = "software-engineer";
const t = (kind: Trace["kind"], extra: Partial<Trace> = {}): ChannelMsg =>
  ({ type: "trace", feature_id: "f", role: SE, kind, text: "", ...extra }) as ChannelMsg;
const agent = (call: string) =>
  t("tool_use", { tool: "Agent", call, input: { subagent_type: "review" } });
/** The status cues only: [fig, icon]. */
const errors = (cs: Cue[]) =>
  cs.flatMap((c) => (c.action.kind === "status" ? [[c.fig, c.action.icon]] : []));

test("test_a_stopped_subagent_leaves_the_office_with_an_error_mark_like_a_failed_one", () => {
  for (const status of ["failed", "killed", "stopped"]) {
    const d = new Director();
    d.direct([agent("c")], 0);
    const cues = d.direct([t("task", { call: "c", input: { status } })], 1);
    assert.deepEqual(
      errors(cues),
      [
        [SE, "error"],
        ["sub:c", "error"],
      ],
      status,
    );
    assert.equal(cues.at(-1)?.action.kind, "leave", status);
  }
});

test("test_a_foreground_subagent_whose_last_task_line_says_running_leaves_without_an_error", () => {
  const d = new Director();
  d.direct([agent("c")], 0);
  d.direct([t("task", { call: "c", text: "reading", input: { status: "running" } })], 1);
  const cues = d.direct([t("tool_result", { call: "c", input: { async: false } })], 2);
  assert.deepEqual(errors(cues), []);
  assert.ok(cues.some((c) => c.action.kind === "leave"));
});
