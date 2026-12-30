import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { chatId } from "../src/server/editor/messages.ts";
import { ASK_TOOL } from "../src/server/editor/picker.ts";
import { sleep } from "../src/std/aio.ts";
import { BASH, toolCallerApp, waitingSlips } from "./support/hand.ts";
import { startServer } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

type Json = Record<string, unknown>;

interface ToolCall {
  id: string;
  function: { name: string; arguments: string };
}

interface Chunk {
  choices: { delta: { content?: string; tool_calls?: ToolCall[] }; finish_reason: string }[];
}

interface Question {
  header: string;
  question: string;
  options?: { label: string }[];
  allowFreeformInput?: boolean;
}

interface EditorTurnResult {
  call: ToolCall | null;
  text: string;
  stop: string;
}

interface EditorSide {
  turn: (messages: Json[]) => Promise<EditorTurnResult>;
  questions: (call: ToolCall) => Question[];
  picked: (call: ToolCall, answers: Json) => Json[];
  option: (label: string) => Json;
}

const functionTool = (name: string): Json => ({
  type: "function",
  function: { name, parameters: {} },
});
const ASK = [{ role: "user", content: "<userRequest>go</userRequest>" }];

function editor(url: string): EditorSide {
  const turn = async (messages: Json[]): Promise<EditorTurnResult> => {
    const response = await fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        stream: true,
        tools: [functionTool("read_file"), functionTool(ASK_TOOL)],
        messages,
      }),
    });
    const chunks = (await response.text())
      .split(/\r?\n/)
      .filter((ln) => ln.startsWith("data: {"))
      .map((ln) => JSON.parse(ln.slice(6)) as Chunk)
      .filter((c) => c.choices.length > 0);
    const deltas = chunks.map((c) => c.choices[0].delta);
    const call = deltas.find((d) => "tool_calls" in d)?.tool_calls?.[0] ?? null;
    return {
      call,
      text: deltas.map((d) => d.content ?? "").join(""),
      stop: chunks.at(-1)?.choices[0].finish_reason ?? "",
    };
  };
  const questions = (call: ToolCall): Question[] => JSON.parse(call.function.arguments).questions;
  const picked = (call: ToolCall, answers: Json): Json[] => [
    { role: "assistant", content: "", tool_calls: [call] },
    { role: "tool", tool_call_id: call.id, content: JSON.stringify({ answers }) },
  ];
  const option = (label: string): Json => ({ selected: [label], freeText: null, skipped: false });
  return { turn, questions, picked, option };
}

test("test_a_tool_slip_is_a_picker_with_three_options_and_a_typed_message_denies_it_and_steers", async () => {
  {
    freshHome();
    const { app, project, brain } = toolCallerApp("always-ask");
    const server = await startServer(app);
    try {
      const editorSide = editor(server.url);
      brain.plan = [BASH];
      let { call } = await editorSide.turn(ASK);
      assert.ok(call);
      const [slip] = waitingSlips(project, "tool");
      const [question, ...rest] = editorSide.questions(call);
      assert.equal(rest.length, 0);
      assert.equal(question.header, slip[0]);
      assert.equal(question.question, "Allow Bash? npm test");
      assert.deepEqual(
        question.options?.map((option): string => option.label),
        ["Approve", "Approve Bash for this chat", "Deny"],
      );
      assert.equal(question.allowFreeformInput, false);

      const denied = await editorSide.turn([
        ...ASK,
        ...editorSide.picked(call, { [question.header]: editorSide.option("Deny") }),
      ]);
      assert.ok(denied.text.includes("denied Bash"), denied.text);
      assert.deepEqual(brain.told, ["the human denied it"]);
      assert.deepEqual(waitingSlips(project, "tool"), []);

      const again = [
        ...ASK,
        { role: "assistant", content: "ok" },
        { role: "user", content: "again" },
      ];
      brain.plan = [BASH];
      ({ call } = await editorSide.turn(again));
      assert.ok(call);
      const key = editorSide.questions(call)[0].header;
      const chosen = editorSide.option("Approve Bash for this chat");
      const ok = await editorSide.turn([...again, ...editorSide.picked(call, { [key]: chosen })]);
      assert.ok(ok.text.includes("approved Bash for this chat"), ok.text);
      assert.deepEqual(brain.told.slice(-1), [null]);
      brain.plan = [BASH];
      const quiet = await editorSide.turn([
        ...again,
        { role: "assistant", content: "x" },
        { role: "user", content: "once more" },
      ]);
      assert.equal(quiet.call, null);
      assert.deepEqual(brain.told.slice(-1), [null]);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { app, project, brain } = toolCallerApp("always-ask");
    const server = await startServer(app);
    try {
      const editorSide = editor(server.url);
      brain.plan = [BASH];
      const { call } = await editorSide.turn(ASK);
      assert.ok(call);
      const key = editorSide.questions(call)[0].header;
      const skipped = { [key]: { selected: [], freeText: "go on", skipped: false } };
      const chat = chatId(ASK, project.repo);
      const pending = editorSide.turn([...ASK, ...editorSide.picked(call, skipped)]);
      const notes = (): string[] =>
        project.log.load(chat).map((m) => (m.type === "notify" ? m.text : ""));
      for (let i = 0; i < 100 && !notes().some((t) => t.includes("still waiting")); i++) {
        await sleep(20);
      }
      assert.ok(
        notes().some((t) => t.includes("tool call still waiting")),
        notes().join("\n"),
      );
      assert.equal(waitingSlips(project, "tool").length, 1);
      project.lobby.stop(chat);
      await pending;
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { app, project, brain } = toolCallerApp("always-ask");
    const server = await startServer(app);
    try {
      const editorSide = editor(server.url);
      brain.plan = [BASH];
      brain.hear = true;
      const { call } = await editorSide.turn(ASK);
      assert.ok(call);
      assert.equal(waitingSlips(project, "tool").length, 1);
      const sent = { role: "assistant", content: "", tool_calls: [call] };
      const then = await editorSide.turn([
        ...ASK,
        sent,
        { role: "user", content: "use lint instead" },
      ]);
      assert.equal(then.stop, "stop");
      assert.deepEqual(brain.told, ["the human sent a message instead: use lint instead"]);
      assert.deepEqual(brain.heard, ["use lint instead"]);
      assert.deepEqual(waitingSlips(project, "tool"), []);
      assert.ok(!then.text.includes("still waiting"), then.text);
    } finally {
      await server.close();
    }
  }
});

test("test_a_change_is_a_picker_and_a_chat_first_followed_is_put_the_slips_that_wait", async () => {
  {
    freshHome();
    const { app, repo, project, brain } = toolCallerApp();
    writeFileSync(path.join(repo, "a.txt"), "old");
    const server = await startServer(app);
    try {
      const editorSide = editor(server.url);
      brain.writes = { "a.txt": "new" };
      const first = await editorSide.turn(ASK);
      assert.ok(first.call);
      const [slip] = waitingSlips(project, "change");
      const [question] = editorSide.questions(first.call);
      assert.equal(question.header, slip[0]);
      assert.deepEqual(
        question.options?.map((option): string => option.label),
        ["Approve", "Reject"],
      );
      assert.ok(question.question.startsWith("Approve Change #1: 1 file"), question.question);
      assert.ok(first.text.includes("**Change #1: 1 file"), first.text);
      assert.ok(!first.text.includes("Gate"), first.text);

      const rejected = [
        ...ASK,
        ...editorSide.picked(first.call, { [question.header]: editorSide.option("Reject") }),
      ];
      const why = await editorSide.turn(rejected);
      assert.ok(why.call);
      const [whyQuestion] = editorSide.questions(why.call);
      assert.equal(whyQuestion.header, `${slip[0]} · what to change`);
      assert.ok(!("options" in whyQuestion));
      const typed = {
        [whyQuestion.header]: { selected: [], freeText: "keep the old one", skipped: false },
      };
      const done = await editorSide.turn([...rejected, ...editorSide.picked(why.call, typed)]);
      assert.ok(done.text.includes("change #1 rejected: keep the old one"), done.text);
      assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "old");
      for (let i = 0; i < 100 && brain.asked.length < 2; i++) await sleep(20);
      assert.ok(brain.asked[1]?.includes("keep the old one"), brain.asked.join("\n"));
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { app, repo, project, brain } = toolCallerApp();
    writeFileSync(path.join(repo, "a.txt"), "old");
    const server = await startServer(app);
    try {
      const editorSide = editor(server.url);
      const chat = chatId(ASK, project.repo);
      brain.writes = { "a.txt": "new" };
      await project.lobby.say("go", { chat }).promise;
      assert.equal(waitingSlips(project, "change").length, 1);
      const stats = [
        ...ASK,
        { role: "assistant", content: "ok" },
        { role: "user", content: "<userRequest>/stats</userRequest>" },
      ];
      const seen = await editorSide.turn(stats);
      assert.ok(seen.call, seen.text);
      const [question] = editorSide.questions(seen.call);
      assert.equal(question.header, waitingSlips(project, "change")[0][0]);
      const approved = await editorSide.turn([
        ...stats,
        ...editorSide.picked(seen.call, { [question.header]: editorSide.option("Approve") }),
      ]);
      assert.ok(approved.text.includes("change #1 approved"), approved.text);
      assert.deepEqual(waitingSlips(project, "change"), []);
    } finally {
      await server.close();
    }
  }
});
