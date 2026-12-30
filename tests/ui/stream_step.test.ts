import assert from "node:assert/strict";
import { test } from "node:test";
import { showProject, streamStep } from "../../ui/src/api.ts";

test("test_a_stream_message_that_names_another_project_is_the_last_one_delivered", () => {
  showProject("D:/code/shop");
  assert.equal(streamStep({ type: "project", channel: "", repo: "D:/code/shop" }), "drop");
  assert.equal(streamStep({ type: "project", channel: "", repo: "D:/code/blog" }), "deliver_last");
  assert.equal(streamStep({ type: "reset", channel: "web:a" }), "deliver");
  showProject("");
});
