import assert from "node:assert/strict";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  newTraceEvent,
  type TraceListener,
} from "../src/core/domain.ts";
import { homeDir } from "../src/core/home.ts";
import { Users } from "../src/core/users.ts";
import { FLOWS_OFF } from "../src/orchestrator/orchestrator.ts";
import { State } from "../src/orchestrator/state.ts";
import { images } from "../src/server/editor/messages.ts";
import { ASK_TOOL } from "../src/server/editor/picker.ts";
import { MissingKeyError } from "../src/std/compat.ts";
import { companyApp, personalApp, startServer, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies and chunks are JSON, read by key
type Json = Record<string, any>;

const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

const result = (sessionId: string, text: string, structured?: Json, costUsd = 0) =>
  newBrainResult({ sessionId, text, structured: structured ?? null, costUsd });

/** A real directory with its on-disk spelling (what `Path.resolve()` gives). */
const realDir = (): string => realpathSync.native(tmpDir());

/** A call an editor response ended with that no later request answered yet, with what answers it. */
interface Held {
  url: string;
  headers: Json;
  body: Json;
  call: Json;
}
const held = new Map<string, Held>();
const answered = new Set<string>();
const reading: Promise<unknown>[] = [];

/**
 * A request to the endpoint. It remembers the tool calls the response ends with until a later
 * request answers them: a test that fails meanwhile leaves its turn waiting on the editor for ten
 * minutes (a live timer that keeps the process and `stop` waiting), so `shut` answers them.
 */
const post = async (url: string, route: string, body: unknown, headers: Json = {}) => {
  const sent = body as Json;
  for (const m of (sent.messages ?? []) as Json[]) {
    if (m.role === "tool") {
      held.delete(m.tool_call_id);
      answered.add(m.tool_call_id);
    }
  }
  const r = await fetch(url + route, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000), // a request that never answers fails its test, it does not wait
  });
  if (route === "/v1/chat/completions" && sent.stream === true) {
    reading.push(
      r
        .clone()
        .text()
        .then((text) => {
          for (const c of chunksOf(text)) {
            for (const call of c.choices[0]?.delta?.tool_calls ?? []) {
              if (!answered.has(call.id)) held.set(call.id, { url, headers, body: sent, call });
            }
          }
        })
        .catch(() => {}),
    );
  }
  return r;
};

/** Stops the server; first answers the editor calls no request did, so no turn waits on them. */
async function shut(server: { close(): Promise<void> }): Promise<void> {
  await Promise.allSettled(reading.splice(0));
  for (const [id, h] of [...held]) {
    held.delete(id);
    const release = [
      ...(h.body.messages as Json[]),
      { role: "assistant", content: "", tool_calls: [h.call] },
      { role: "tool", tool_call_id: id, content: "the test ended" },
    ];
    try {
      const r = await post(
        h.url,
        "/v1/chat/completions",
        { ...h.body, messages: release },
        h.headers,
      );
      await r.text();
    } catch {
      // the turn is gone or already over: nothing waits on that call
    }
  }
  await server.close();
}

/** The JSON chunks (`data: {`) of a streamed completion. */
const chunksOf = (text: string): Json[] =>
  text
    .split(/\r?\n/)
    .filter((ln) => ln.startsWith("data: {"))
    .map((ln) => JSON.parse(ln.slice(6)));

const said = (chunks: Json[]): string =>
  chunks.map((c) => c.choices[0]?.delta?.content ?? "").join("");

/** Routes to IT; the developer then reads a file through the editor's `read_file`. */
class EditorBrain extends FakeBrain {
  override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
    this.requests.push(request);
    if (request.functions.length === 0) return result("s-route", "", ROUTE);
    const read = request.functions.find((f) => f.name === "read_file");
    if (read === undefined) throw new MissingKeyError("'read_file'");
    const got = await read.handler({ filePath: "a.py" });
    trace?.(newTraceEvent({ kind: "result", text: `saw ${got}` }));
    return result("s-dev", `saw ${got}`);
  }
}

/** The last of the picker's questions: the gate's own. */
const last = (q: Json[]): Json => q[q.length - 1];

const fn = (name: string) => ({ type: "function", function: { name, parameters: {} } });

async function personalServer() {
  const { app, project } = personalApp(realpathSync.native(tmpDir()), new FakeBrain());
  const server = await startServer(app);
  return { project, server };
}

/**
 * Routes to IT; the developer reads a file through the editor, then answers with what the
 * human typed meanwhile.
 */
class SteeredBrain extends FakeBrain {
  override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
    this.requests.push(request);
    if (request.functions.length === 0) return result("s-route", "", ROUTE);
    const read = request.functions.find((f) => f.name === "read_file");
    if (read === undefined) throw new MissingKeyError("'read_file'");
    const got = await read.handler({ filePath: "a.py" });
    const { text: heard } = await (request.steers as NonNullable<BrainRequest["steers"]>)();
    trace?.(newTraceEvent({ kind: "result", text: `saw ${got}; heard ${heard}` }));
    return result("s-dev", "");
  }
}

test("test_chat_completions_streams_one_lobby_turn_and_an_editor_that_names_its_workspace_gets_that_repo", async () => {
  {
    // chat completions streams one lobby turn
    freshHome();
    // VS Code BYOK shape: history is the editor's, the last user message is the turn;
    // the stream carries the developer's lines and ends with [DONE].
    const dir = realDir();
    const brain = new FakeBrain(
      result("s-route", "", ROUTE),
      result("s-dev", "Chào!", undefined, 0.001),
    );
    const { app } = personalApp(dir, brain, { repo: dir });
    const server = await startServer(app);
    try {
      const body = {
        model: "luxebots",
        stream: true,
        reasoning_effort: "low",
        messages: [
          { role: "system", content: "You are Copilot." },
          { role: "user", content: "old" },
          { role: "assistant", content: "old reply" },
          {
            role: "user",
            content: [
              {
                type: "text",
                text:
                  "<current_datetime>2026</current_datetime>\n\nxin chào\n\n" +
                  "<system_reminder>\nrename the chat\n</system_reminder>",
              },
            ],
          },
        ],
      };
      const complete = "/v1/chat/completions";
      let r = await post(server.url, complete, body);
      assert.equal(r.status, 200);
      const events = (await r.text())
        .split(/\r?\n/)
        .filter((ln) => ln.startsWith("data: "))
        .map((ln) => ln.slice(6));
      assert.equal(events.at(-1), "[DONE]");
      const chunks = events.slice(0, -1).map((e) => JSON.parse(e));
      assert.ok(
        said(chunks).includes("Chào!") && chunks.at(-1).choices[0].finish_reason === "stop",
      );
      assert.equal(brain.requests[0].instruction, "xin chào"); // last user message only
      assert.equal(brain.requests[0].effort, "low");
      // non-stream shape
      r = await post(server.url, complete, { ...body, stream: false });
      assert.equal(r.status, 200);
      assert.equal(((await r.json()) as Json).choices[0].message.role, "assistant");
      // A /command from the editor runs in its chat and answers there; keys never do.
      const cmd = { ...body, stream: false, messages: [{ role: "user", content: "/status" }] };
      r = await post(server.url, complete, cmd);
      assert.ok(((await r.json()) as Json).choices[0].message.content.includes("loggedIn: True"));
      for (const secret of ["/login api sk-ant-x", "here: sk-ant-x"]) {
        cmd.messages = [{ role: "user", content: secret }];
        assert.equal((await post(server.url, complete, cmd)).status, 400);
      }
      // An editor that names its workspace gets that repo: own log, agents run there.
      const other = realDir();
      brain.queue(result("s-route", "", ROUTE), result("s-dev2", "Chào!", undefined, 0.001));
      const env = `<environment_context>\n* Current working directory: ${other}\n`;
      const msgs = [
        { role: "system", content: env },
        { role: "user", content: "ở đây" },
      ];
      r = await post(server.url, complete, { ...body, stream: false, messages: msgs });
      assert.equal(r.status, 200);
      assert.ok(((await r.json()) as Json).choices[0].message.content.includes("Chào!"));
      assert.equal(brain.requests.at(-1)?.cwd, other);
      // The web UI followed the editor's workspace; the picker switches back.
      assert.equal(((await (await fetch(`${server.url}/api/status`)).json()) as Json).repo, other);
      assert.equal(
        ((await (await fetch(`${server.url}/api/status`)).json()) as Json).routines,
        true,
      );
      const chats = (await (await fetch(`${server.url}/api/chats`)).json()) as Json[];
      assert.equal(chats.length, 1);
      const [chat] = chats;
      assert.deepEqual([chat.title, chat.source], ["ở đây", "vscode"]); // one chat per conversation
      const log = (await (
        await fetch(`${server.url}/api/log?channel=${encodeURIComponent(chat.id)}`)
      ).json()) as Json[];
      assert.ok(log.map((m) => m.text).includes("Chào!"));
      assert.equal((await post(server.url, "/api/project", { repo: dir })).status, 200);
      assert.equal(((await (await fetch(`${server.url}/api/status`)).json()) as Json).repo, dir);
      const titles = ((await (await fetch(`${server.url}/api/chats`)).json()) as Json[]).map(
        (c) => c.title,
      );
      assert.ok(!titles.includes("ở đây")); // the default project's chats are untouched
    } finally {
      await shut(server);
    }
  }
  {
    // an image type the api does not take never reaches a request
    freshHome();
    const part = (type: string) => ({
      type: "image_url",
      image_url: { url: `data:${type};base64,AAAA` },
    });
    const messages = [
      { role: "user", content: [part("image/bmp"), part("image/png"), part("image/heic")] },
    ];
    assert.deepEqual(images(messages), [{ mediaType: "image/png", data: "AAAA" }]);
  }
  {
    // an editor request with tools that is not a list is an ordinary chat
    freshHome();
    const { server } = await personalServer();
    try {
      for (const tools of [false, 0, "", null, {}]) {
        const r = await fetch(`${server.url}/v1/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            stream: true,
            tools,
            messages: [{ role: "user", content: "/telegram" }],
          }),
        });
        assert.equal(r.status, 200, JSON.stringify(tools));
      }
    } finally {
      await shut(server);
    }
  }
});

test("test_agent_mode_runs_tools_in_the_editor_and_a_message_typed_meanwhile_steers_it", async () => {
  {
    // agent mode runs tools in the editor across requests
    freshHome();
    // MCP-first: the developer gets the editor's tools instead of the built-ins (its Bash is
    // the editor's terminal, where the human allows each command); a call ends the response
    // with tool_calls and the editor's next request, carrying the result, continues the turn.
    const dir = realDir();
    const brain = new EditorBrain();
    const { app } = personalApp(dir, brain, { repo: dir });
    const server = await startServer(app);
    try {
      const complete = "/v1/chat/completions";
      const ask = [{ role: "user", content: "đọc a.py" }];
      const body = { stream: true, tools: [fn("read_file"), fn("run_in_terminal")], messages: ask };
      const chunks = async (r: Response) => {
        assert.equal(r.status, 200);
        return chunksOf(await r.text());
      };

      const first = await chunks(await post(server.url, complete, body));
      const withCalls = first.find((c) => "tool_calls" in c.choices[0].delta);
      assert.ok(withCalls);
      const [call, ...more] = withCalls.choices[0].delta.tool_calls;
      assert.equal(more.length, 0);
      // Python-bug-free formatting differs: the bridge writes compact JSON (JSON.stringify)
      assert.equal(call.function.name, "read_file");
      assert.deepEqual(JSON.parse(call.function.arguments), { filePath: "a.py" });
      assert.equal(first.at(-1)?.choices[0].finish_reason, "tool_calls");
      const dev = brain.requests.at(-1) as BrainRequest;
      assert.deepEqual(
        dev.functions.map((f) => f.name),
        [
          "read_file",
          "run_in_terminal",
          "recall",
          "remember",
          "forget",
          "search_chats",
          "read_pdf",
          "show_figure",
        ], // the editor's tools, then the memory's
      );
      assert.deepEqual(dev.tools, ["WebSearch", "WebFetch", "Agent", "SendMessage"]); // every built-in file tool off; the crew borrows them too
      assert.deepEqual(
        dev.subagents.map((s) => s.tools),
        [["read_file"], ["read_file"]],
      );

      const reply = [
        { role: "assistant", content: "", tool_calls: [call] },
        { role: "tool", tool_call_id: call.id, content: "print(1)" },
      ];
      const then = await chunks(
        await post(server.url, complete, { ...body, messages: [...ask, ...reply] }),
      );
      assert.ok(
        said(then).includes("saw print(1)") && then.at(-1)?.choices[0].finish_reason === "stop",
      );
      assert.equal(brain.requests.length, 2); // the same turn went on: no new lobby turn
      // A result for a turn that is gone is refused, not re-run as a new turn.
      const r = await post(server.url, complete, { ...body, messages: [...ask, ...reply] });
      assert.ok(r.status === 410 && brain.requests.length === 2);
    } finally {
      await shut(server);
    }
  }
  {
    // a message typed while the agent works in vscode steers it
    freshHome();
    // VS Code's "Steer with message" runs the calls, ends its request and sends the message
    // in a new one whose history carries their results: the calls get them, the developer at
    // work reads the message, and the new response carries the same turn on. A call with no
    // result there (VS Code cancelled it) is told so instead of waiting ten minutes.
    const dir = realDir();
    const brain = new SteeredBrain();
    const { app } = personalApp(dir, brain, { repo: dir });
    const server = await startServer(app);
    try {
      const tools = [fn("read_file")];
      const turn = async (messages: Json[]): Promise<Json[]> => {
        const r = await post(server.url, "/v1/chat/completions", { stream: true, tools, messages });
        return chunksOf(await r.text());
      };

      const steer = async (ask: string, results: string[], text: string): Promise<string> => {
        const asked = [{ role: "user", content: ask }];
        const first = (await turn(asked)).find((c) => "tool_calls" in c.choices[0].delta);
        assert.ok(first);
        const [call] = first.choices[0].delta.tool_calls;
        const sent = { role: "assistant", content: "", tool_calls: [call] };
        const ran = results.map((r) => ({ role: "tool", tool_call_id: call.id, content: r }));
        const then = await turn([...asked, sent, ...ran, { role: "user", content: text }]);
        assert.equal(then.at(-1)?.choices[0].finish_reason, "stop");
        return said(then);
      };

      assert.ok(
        (await steer("đọc a.py", ["print(1)"], "dùng tab nhé")).includes(
          "saw print(1); heard dùng tab nhé",
        ),
      );
      assert.equal(brain.requests.length, 2); // router + developer: the same turn went on
      const chatIds = ((await (await fetch(`${server.url}/api/chats`)).json()) as Json[]).map(
        (c) => c.id,
      );
      assert.equal(chatIds.length, 1);
      const log = (await (
        await fetch(`${server.url}/api/log?channel=${encodeURIComponent(chatIds[0])}`)
      ).json()) as Json[];
      const human = log.filter((m) => m.type === "human").map((m) => [m.text, m.told ?? null]);
      assert.deepEqual(human, [
        ["đọc a.py", null],
        ["dùng tab nhé", true],
      ]);

      const requests = () => brain.requests.length;
      const cancelled = await steer("đọc b.py", [], "thôi");
      assert.ok(
        cancelled.includes("saw no result came back: the human sent a new message instead"),
      );
      assert.ok(cancelled.includes("heard thôi") && requests() === 4);
    } finally {
      await shut(server);
    }
  }
});

test("test_a_gate_in_agent_mode_is_answered_in_vscodes_question_picker", async () => {
  {
    // a gate in agent mode is answered in vscodes question picker
    freshHome();
    // Agent mode offers VS Code's question picker: a feature's gate goes out as one (the
    // spec's open questions, then Approve / Reject). Approve decides at once, with the human's
    // answers on the spec; Reject asks what should change (skipping that goes back to Approve
    // / Reject) and rejects with it; a skipped picker decides nothing.
    const plan = {
      tasks: [{ id: "api", role: "software-engineer", instruction: "i", dependsOn: [] }],
    };
    const spec = {
      ...SPEC,
      questions: [{ question: "Auth?", options: ["session", "JWT"], recommended: 0 }],
    };
    const brain = new FakeBrain(
      result("s-route", "", { ...ROUTE, flow: "start" }),
      result("s-ba", "", spec, 0.1),
      result("s-plan", "", plan, 0.1),
      result("s-plan2", "", plan, 0.1),
    );
    const dir = realDir();
    const { app, project: p } = personalApp(dir, brain, { repo: dir });
    const server = await startServer(app);
    try {
      const ask = [{ role: "user", content: "<userRequest>build a login API</userRequest>" }];
      const body = { stream: true, tools: [fn("read_file"), fn(ASK_TOOL)], messages: ask };

      const turn = async (messages: Json[]): Promise<[Json[], string]> => {
        const r = await post(server.url, "/v1/chat/completions", { ...body, messages });
        const deltas = chunksOf(await r.text())
          .filter((c) => c.choices.length > 0)
          .map((c) => c.choices[0].delta);
        return [deltas, deltas.map((d) => d.content ?? "").join("")];
      };

      const picker = async (messages: Json[]): Promise<[Json, Json[], string]> => {
        const [deltas, text] = await turn(messages);
        const withCalls = deltas.find((d) => "tool_calls" in d);
        assert.ok(withCalls);
        const [call, ...more] = withCalls.tool_calls;
        assert.equal(more.length, 0);
        assert.equal(call.function.name, ASK_TOOL);
        return [call, JSON.parse(call.function.arguments).questions, text];
      };

      const reply = (call: Json, answers: Json): Json[] => [
        { role: "assistant", content: "", tool_calls: [call] },
        { role: "tool", tool_call_id: call.id, content: JSON.stringify({ answers }) },
      ];

      /** The picker's reply: the spec questions' picks, then the gate's option. */
      const answer = (call: Json, q: Json[], picked: string[], picks: string[] = []): Json[] => {
        const a: Json = {};
        picks.forEach((pick, i) => {
          a[q[i].header] = { selected: [pick], freeText: null, skipped: false };
        });
        a[last(q).header] = { selected: picked, freeText: null, skipped: picked.length === 0 };
        return reply(call, a);
      };

      /** The reply to "what should change": typed, or skipped (null). */
      const why = (call: Json, q: Json[], text: string | null): Json[] => {
        assert.equal(q.length, 1);
        const [x] = q;
        assert.ok(!("options" in x)); // a text box only
        return reply(call, {
          [x.header]: { selected: [], freeText: text, skipped: text === null },
        });
      };

      const feature = (fid: string) => p.orch.feature(fid);
      let [call, q, text] = await picker(ask);
      const [fid, ...rest] = p.orch.featureIds();
      assert.equal(rest.length, 0);
      assert.ok(text.includes(`Gate \`spec\` · ${fid}`) && !text.includes("/approve"));
      assert.equal(q[0].question, "Auth?");
      assert.deepEqual(q[0].options[0], { label: "session", recommended: true });
      assert.deepEqual(
        last(q).options.map((o: Json) => o.label),
        ["Approve", "Reject"],
      );
      assert.equal(q.length, 2);
      // Approve, picking the option the BA did not recommend: the spec carries the answer.
      let msgs = [...ask, ...answer(call, q, ["Approve"], ["JWT"])];
      [call, q, text] = await picker(msgs); // approved -> plan -> the plan's picker
      assert.ok(feature(fid).state === State.PLAN_GATE && text.includes(`Gate \`plan\` · ${fid}`));
      assert.equal(feature(fid).spec?.questions[0].answer, "JWT");
      // the tech-lead plans with it
      assert.ok(brain.requests.at(-1)?.instruction.includes('"answer": "JWT"'));
      const planned = brain.requests.length;
      msgs = [...msgs, ...answer(call, q, ["Reject"])];
      [call, q] = await picker(msgs); // Reject: what should change? Nothing decided yet.
      msgs = [...msgs, ...why(call, q, null)];
      [call, q] = await picker(msgs); // skipped: back to Approve / Reject
      assert.deepEqual(
        last(q).options.map((o: Json) => o.label),
        ["Approve", "Reject"],
      );
      assert.ok(brain.requests.length === planned && feature(fid).state === State.PLAN_GATE);
      msgs = [...msgs, ...answer(call, q, ["Reject"])];
      [call, q] = await picker(msgs);
      msgs = [...msgs, ...why(call, q, "add logout")];
      [call, q, text] = await picker(msgs); // replanned: asked again
      assert.ok(text.includes(`feature ${fid} plan rejected: add logout`));
      // the tech-lead replans with it
      assert.ok(brain.requests.at(-1)?.instruction.includes("add logout"));
      [, text] = await turn([...msgs, ...answer(call, q, [])]);
      // skipped
      assert.ok(text.includes("gate still waiting") && feature(fid).state === State.PLAN_GATE);
    } finally {
      await shut(server);
    }
  }
  {
    // a picker answer while the flow is off says only that it is off
    freshHome();
    const brain = new FakeBrain(
      result("s-route", "", { ...ROUTE, flow: "start" }),
      result("s-ba", "", SPEC, 0.1),
    );
    const dir = realDir();
    const { app, project: p } = personalApp(dir, brain, { repo: dir });
    const server = await startServer(app);
    try {
      const ask = [{ role: "user", content: "<userRequest>build a login API</userRequest>" }];
      const turn = async (messages: Json[]): Promise<[Json[], string]> => {
        const r = await post(server.url, "/v1/chat/completions", {
          stream: true,
          tools: [fn("read_file"), fn(ASK_TOOL)],
          messages,
        });
        const deltas = chunksOf(await r.text())
          .filter((c) => c.choices.length > 0)
          .map((c) => c.choices[0].delta);
        return [deltas, deltas.map((d) => d.content ?? "").join("")];
      };
      const [deltas] = await turn(ask);
      const [call] = deltas.find((d) => "tool_calls" in d)?.tool_calls ?? [];
      const [fid] = p.orch.featureIds();
      const q = JSON.parse(call.function.arguments).questions as Json[];
      p.settings.setFlows(false);
      const a = { [last(q).header]: { selected: ["Approve"], freeText: null, skipped: false } };
      const [, text] = await turn([
        ...ask,
        { role: "assistant", content: "", tool_calls: [call] },
        { role: "tool", tool_call_id: call.id, content: JSON.stringify({ answers: a }) },
      ]);
      assert.ok(text.includes(FLOWS_OFF));
      assert.ok(!text.includes(`feature ${fid} ${FLOWS_OFF}`));
      assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
    } finally {
      await shut(server);
    }
  }
});

test("test_company_server_keeps_users_apart_and_its_own_disk_out_of_reach", async () => {
  // `luxebots serve`: every request needs a personal key; a project is one (user, workspace
  // as their editor names it) and its agents start in an empty folder; they get the editor's
  // tools with a note on where the workspace is, or no file tool at all; nobody answers
  // another user's tool call; the commands that change the server for all are the admin's.
  const brain = new EditorBrain();
  const users = new Users(path.join(homeDir(), "users.json"));
  const alice = users.add("alice", true);
  const bob = users.add("bob");
  assert.ok(!readFileSync(path.join(homeDir(), "users.json"), "utf-8").includes("hc_")); // hashes only
  const server = await startServer(companyApp(users, brain).app);
  try {
    const info =
      "<environment_info>\nThe user's current OS is: Windows\n</environment_info>\n" +
      "<workspace_info>\nI am working in a workspace with the following folders:\n" +
      "- C:\\Users\\dev\\app \n</workspace_info>";
    const ask = [
      { role: "user", content: info },
      { role: "user", content: "<userRequest>đọc a.py</userRequest>" },
    ];
    const body = { stream: true, tools: [fn("read_file"), fn("run_in_terminal")], messages: ask };
    const key = (k: string) => ({ authorization: `Bearer ${k}` });
    const complete = (k: string, b: Json) => post(server.url, "/v1/chat/completions", b, key(k));
    const chunks = async (r: Response) => {
      assert.equal(r.status, 200);
      return chunksOf(await r.text());
    };
    const getJson = async (route: string, headers: Json = {}) =>
      (await fetch(server.url + route, { headers })).json() as Promise<Json>;

    assert.equal((await post(server.url, "/v1/chat/completions", body)).status, 401);
    assert.equal((await complete("hc_wrong", body)).status, 401);
    assert.equal((await fetch(`${server.url}/api/chats`)).status, 401);

    const first = await chunks(await complete(alice, body));
    const withCalls = first.find((c) => "tool_calls" in c.choices[0].delta);
    assert.ok(withCalls);
    const [call] = withCalls.choices[0].delta.tool_calls;
    let dev = brain.requests.at(-1) as BrainRequest;
    assert.deepEqual(dev.tools, ["WebSearch", "WebFetch", "Agent", "SendMessage"]); // WebFetch: refused by the brain itself here (`disk: false`)
    assert.deepEqual(
      dev.functions.map((f) => f.name),
      [
        "read_file",
        "run_in_terminal",
        "recall",
        "remember",
        "forget",
        "search_chats",
        "read_pdf",
        "show_figure",
      ],
    ); // the editor's tools, then the memory's
    for (const prompt of [dev.systemPrompt, ...dev.subagents.map((s) => s.prompt)]) {
      assert.ok(
        prompt.includes("`C:\\Users\\dev\\app`") && prompt.includes("current OS is: Windows"),
      );
    }
    assert.equal(
      dev.cwd,
      path.join(homeDir(), "users", "alice", "projects", "C-Users-dev-app", "cwd"),
    );
    assert.equal(readdirSync(dev.cwd).length, 0);

    // Bob, same folder name and same words: his own project; Alice's call is not his.
    const reply = [
      { role: "assistant", content: "", tool_calls: [call] },
      { role: "tool", tool_call_id: call.id, content: "print(1)" },
    ];
    assert.equal((await complete(bob, { ...body, messages: [...ask, ...reply] })).status, 410);
    const then = await chunks(await complete(alice, { ...body, messages: [...ask, ...reply] }));
    assert.ok(said(then).includes("saw print(1)"));
    assert.equal((await getJson("/api/chats", key(alice))).length, 1);
    assert.deepEqual(await getJson("/api/chats", key(bob)), []);
    const status = await getJson("/api/status", key(alice));
    assert.ok(status.repo === "C:\\Users\\dev\\app" && status.repo === status.repos[0]);

    // Nothing lent (Ask mode; a request that cannot carry tool calls): no file tool at all.
    for (const nothing of [
      { stream: true, messages: ask },
      { stream: false, messages: ask },
    ]) {
      assert.equal((await complete(bob, nothing)).status, 200);
      dev = brain.requests.at(-1) as BrainRequest;
      assert.deepEqual(dev.tools, ["WebSearch", "WebFetch", "Agent", "SendMessage"]);
      assert.deepEqual(
        dev.functions.map((f) => f.name),
        ["recall", "search_chats", "read_pdf", "show_figure"], // none of them writes to the repo: Ask mode keeps them
      );
      assert.deepEqual(
        dev.subagents.map((s) => s.tools),
        [[], []],
      );
      assert.ok(dev.systemPrompt.includes("no tool to reach it"));
    }

    const command = async (k: string, text: string): Promise<string> => {
      const said_ = { stream: false, messages: [{ role: "user", content: text }] };
      return ((await (await complete(k, said_)).json()) as Json).choices[0].message.content;
    };

    assert.ok((await command(bob, "/settings")).includes("admin"));
    assert.ok(!(await command(alice, "/settings")).includes("admin"));
    // The web UI signs in with the same key, kept in a cookie (EventSource sends no header).
    assert.equal((await post(server.url, "/api/session", { key: "hc_wrong" })).status, 401);
    const login = await post(server.url, "/api/session", { key: alice });
    assert.equal(login.status, 200);
    const [setCookie] = login.headers.getSetCookie();
    assert.ok(setCookie.includes("HttpOnly") && setCookie.includes("SameSite=strict"));
    const cookie = { cookie: setCookie.split(";")[0] };
    const me = await getJson("/api/status", cookie);
    assert.deepEqual([me.user, me.admin, me.repo], ["alice", true, "C:\\Users\\dev\\app"]);
    assert.equal(me.routines, false); // a company server has none: the web hides the tab
    const out = await fetch(`${server.url}/api/session`, { method: "DELETE", headers: cookie });
    assert.equal(out.status, 200);
    assert.ok(out.headers.getSetCookie()[0].includes("Max-Age=0")); // the browser drops the cookie
    assert.equal((await fetch(`${server.url}/api/status`)).status, 401);
    users.remove("bob"); // takes effect at once
    assert.equal((await complete(bob, body)).status, 401);
  } finally {
    await shut(server);
  }
});
