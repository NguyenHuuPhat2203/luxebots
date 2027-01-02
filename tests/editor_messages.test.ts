import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chatId,
  type EditorMessage,
  editorContext,
  environment,
  lastUserText,
} from "../src/server/editor/messages.ts";

const said = (content: string): EditorMessage[] => [{ role: "user", content }];

test("test_copilots_blocks_are_taken_out_of_what_the_user_said", () => {
  const text =
    "<context>\nnow\n</context>\n<reminderInstructions>x</reminderInstructions>\n" +
    "<environment_info>OS:  Windows</environment_info>\n" +
    "<editorContext>a.ts</editorContext>\n<userRequest>\n fix <context> it \n</userRequest>";
  assert.equal(lastUserText(said(text)), "fix <context> it");
  assert.equal(environment(said(text)), "OS: Windows");
  assert.equal(editorContext(said(text)), "<editorContext>a.ts</editorContext>");
  assert.equal(lastUserText(said("a <context>b</context> <prompt>c</prompt>")), "c");
});

test("test_a_megabyte_of_unclosed_tags_is_read_in_one_pass", () => {
  const started = performance.now();
  for (const tag of ["context", "editorContext", "userRequest", "prompt", "environment_info"]) {
    const messages = said(`<${tag}>`.repeat(Math.ceil(1_048_576 / tag.length)));
    lastUserText(messages);
    editorContext(messages);
    environment(messages);
    chatId(messages, "repo");
  }
  lastUserText(said(`<context></context>${"<context>".repeat(120_000)}`));
  assert.ok(performance.now() - started < 1000, `${performance.now() - started} ms`);
});
