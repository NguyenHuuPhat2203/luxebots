/** A change and a tool call put to VS Code's question picker, answered by the slip's key, and what the human types while they wait. */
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

// biome-ignore lint/suspicious/noExplicitAny: bodies and chunks are JSON, read by key
type Json = Record<string, any>;

const fn = (name: string) => ({ type: "function", function: { name, parameters: {} } });
const ASK = [{ role: "user", content: "<userRequest>go</userRequest>" }];

/** The editor, talking to the server: one streamed completion at a time. */
function editor(url: string) {
  const turn = async (
    messages: Json[],
  ): Promise<{ call: Json | null; text: string; stop: string }> => {
    const r = await fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stream: true, tools: [fn("read_file"), fn(ASK_TOOL)], messages }),
    });
    const chunks = (await r.text())
      .split(/\r?\n/)
      .filter((ln) => ln.startsWith("data: {"))
      .map((ln) => JSON.parse(ln.slice(6)) as Json)
      .filter((c) => c.choices.length > 0);
    const deltas = chunks.map((c) => c.choices[0].delta);
    const call = deltas.find((d) => "tool_calls" in d)?.tool_calls?.[0] ?? null;
    return {
      call,
      text: deltas.map((d) => d.content ?? "").join(""),
      stop: chunks.at(-1)?.choices[0].finish_reason,
    };
  };
  const questions = (call: Json): Json[] => JSON.parse(call.function.arguments).questions;
  /** The history after the picker `call` came back with `answers` by header. */
  const picked = (call: Json, answers: Json): Json[] => [
    { role: "assistant", content: "", tool_calls: [call] },
    { role: "tool", tool_call_id: call.id, content: JSON.stringify({ answers }) },
  ];
  const option = (label: string) => ({ selected: [label], freeText: null, skipped: false });
  return { turn, questions, picked, option };
}

test("test_a_tool_slip_is_a_picker_with_three_options_and_a_typed_message_denies_it_and_steers", async () => {
  {
    // a tool slip is a picker with three options read back by its key
    freshHome();
    const { app, project: p, brain } = toolCallerApp("always-ask");
    const server = await startServer(app);
    try {
      const ed = editor(server.url);
      brain.plan = [BASH];
      let { call } = await ed.turn(ASK);
      assert.ok(call);
      const [slip] = waitingSlips(p, "tool");
      const [q, ...rest] = ed.questions(call);
      assert.equal(rest.length, 0);
      assert.equal(q.header, slip[0]); // the key names the question, not "<chat> · tool"
      assert.equal(q.question, "Allow Bash? npm test");
      assert.deepEqual(
        q.options.map((o: Json) => o.label),
        ["Approve", "Approve Bash for this chat", "Deny"],
      );
      assert.equal(q.allowFreeformInput, false);

      // the answer is found by that key; Deny goes to the model with its default reason
      const denied = await ed.turn([...ASK, ...ed.picked(call, { [q.header]: ed.option("Deny") })]);
      assert.ok(denied.text.includes("denied Bash"), denied.text);
      assert.deepEqual(brain.told, ["the human denied it"]);
      assert.deepEqual(waitingSlips(p, "tool"), []);

      // Approve for this chat: the call runs, and the next of that tool asks nothing
      const again = [
        ...ASK,
        { role: "assistant", content: "ok" },
        { role: "user", content: "again" },
      ];
      brain.plan = [BASH];
      ({ call } = await ed.turn(again));
      assert.ok(call);
      const key = ed.questions(call)[0].header;
      const chosen = ed.option("Approve Bash for this chat");
      const ok = await ed.turn([...again, ...ed.picked(call, { [key]: chosen })]);
      assert.ok(ok.text.includes("approved Bash for this chat"), ok.text);
      assert.deepEqual(brain.told.slice(-1), [null]);
      brain.plan = [BASH];
      const quiet = await ed.turn([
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
    // a picker answer that names no option leaves a tool call waiting
    freshHome();
    const { app, project: p, brain } = toolCallerApp("always-ask");
    const server = await startServer(app);
    try {
      const ed = editor(server.url);
      brain.plan = [BASH];
      const { call } = await ed.turn(ASK);
      assert.ok(call);
      const key = ed.questions(call)[0].header;
      const skipped = { [key]: { selected: [], freeText: "go on", skipped: false } };
      const chat = chatId(ASK, p.repo);
      const pending = ed.turn([...ASK, ...ed.picked(call, skipped)]); // its response stays open while the call waits
      const notes = () => p.log.load(chat).map((m) => (m.type === "notify" ? m.text : ""));
      for (let i = 0; i < 100 && !notes().some((t) => t.includes("still waiting")); i++) {
        await sleep(20);
      }
      assert.ok(
        notes().some((t) => t.includes("tool call still waiting")),
        notes().join("\n"),
      );
      assert.equal(waitingSlips(p, "tool").length, 1);
      p.lobby.stop(chat); // let the turn go
      await pending;
    } finally {
      await server.close();
    }
  }
  {
    // a message typed while a tool call waits in vscode denies it and steers
    freshHome();
    const { app, project: p, brain } = toolCallerApp("always-ask");
    const server = await startServer(app);
    try {
      const ed = editor(server.url);
      brain.plan = [BASH];
      brain.hear = true;
      const { call } = await ed.turn(ASK);
      assert.ok(call);
      assert.equal(waitingSlips(p, "tool").length, 1);
      // VS Code's "Steer with message" cancels the call that waits for the human's OK: no result
      const sent = { role: "assistant", content: "", tool_calls: [call] };
      const then = await ed.turn([...ASK, sent, { role: "user", content: "use lint instead" }]);
      assert.equal(then.stop, "stop");
      assert.deepEqual(brain.told, ["the human sent a message instead: use lint instead"]);
      assert.deepEqual(brain.heard, ["use lint instead"]);
      assert.deepEqual(waitingSlips(p, "tool"), []);
      assert.ok(!then.text.includes("still waiting"), then.text);
    } finally {
      await server.close();
    }
  }
});

test("test_a_change_is_a_picker_and_a_chat_first_followed_is_put_the_slips_that_wait", async () => {
  {
    // a change is a picker and a reject asks what to change then sends the developer back
    freshHome();
    const { app, repo, project: p, brain } = toolCallerApp();
    writeFileSync(path.join(repo, "a.txt"), "old");
    const server = await startServer(app);
    try {
      const ed = editor(server.url);
      brain.writes = { "a.txt": "new" };
      const first = await ed.turn(ASK);
      assert.ok(first.call);
      const [slip] = waitingSlips(p, "change");
      const [q] = ed.questions(first.call);
      assert.equal(q.header, slip[0]);
      assert.deepEqual(
        q.options.map((o: Json) => o.label),
        ["Approve", "Reject"],
      );
      assert.ok(q.question.startsWith("Approve Change #1: 1 file"), q.question);
      assert.ok(first.text.includes("**Change #1: 1 file"), first.text); // drawn as a change, not as a gate
      assert.ok(!first.text.includes("Gate"), first.text);

      const rejected = [...ASK, ...ed.picked(first.call, { [q.header]: ed.option("Reject") })];
      const why = await ed.turn(rejected);
      assert.ok(why.call);
      const [w] = ed.questions(why.call);
      assert.equal(w.header, `${slip[0]} · what to change`);
      assert.ok(!("options" in w));
      const typed = { [w.header]: { selected: [], freeText: "keep the old one", skipped: false } };
      const done = await ed.turn([...rejected, ...ed.picked(why.call, typed)]);
      assert.ok(done.text.includes("change #1 rejected: keep the old one"), done.text);
      assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "old");
      for (let i = 0; i < 100 && brain.asked.length < 2; i++) await sleep(20);
      assert.ok(brain.asked[1]?.includes("keep the old one"), brain.asked.join("\n"));
    } finally {
      await server.close();
    }
  }
  {
    // a chat the editor first follows is put the slips that already wait in it
    freshHome();
    const { app, repo, project: p, brain } = toolCallerApp();
    writeFileSync(path.join(repo, "a.txt"), "old");
    const server = await startServer(app);
    try {
      const ed = editor(server.url);
      const chat = chatId(ASK, p.repo);
      brain.writes = { "a.txt": "new" };
      await p.lobby.say("go", { chat }).promise; // the change was left before the editor looked at this chat
      assert.equal(waitingSlips(p, "change").length, 1);
      // the chat's next request is a command, which starts no turn: the picker is put all the same
      const stats = [
        ...ASK,
        { role: "assistant", content: "ok" },
        { role: "user", content: "<userRequest>/stats</userRequest>" },
      ];
      const seen = await ed.turn(stats);
      assert.ok(seen.call, seen.text);
      const [q] = ed.questions(seen.call);
      assert.equal(q.header, waitingSlips(p, "change")[0][0]);
      const approved = await ed.turn([
        ...stats,
        ...ed.picked(seen.call, { [q.header]: ed.option("Approve") }),
      ]);
      assert.ok(approved.text.includes("change #1 approved"), approved.text);
      assert.deepEqual(waitingSlips(p, "change"), []);
    } finally {
      await server.close();
    }
  }
});
