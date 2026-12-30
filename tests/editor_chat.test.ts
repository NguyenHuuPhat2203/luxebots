import assert from "node:assert/strict";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { type TestContext, test } from "node:test";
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
import type { StatusBody } from "../src/core/wire.ts";
import { FLOWS_OFF } from "../src/orchestrator/orchestrator.ts";
import { State } from "../src/orchestrator/state.ts";
import { images } from "../src/server/editor/messages.ts";
import { ASK_TOOL } from "../src/server/editor/picker.ts";
import type { Project } from "../src/server/project.ts";
import { type Json, MissingKeyError } from "../src/std/compat.ts";
import { companyApp, personalApp, startServer, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

type ToolCall = { id: string; function: { name: string; arguments: string } };
type Delta = { content?: string; tool_calls?: ToolCall[] };
type Chunk = { choices: { delta: Delta; finish_reason: string | null }[] };
type Message = { role: string; content: unknown; tool_calls?: ToolCall[]; tool_call_id?: string };
type CompletionBody = Json & { messages: Message[] };
type Completion = { choices: { message: { role: string; content: string } }[] };
type Question = {
  header: string;
  question: string;
  options?: { label: string; recommended?: boolean }[];
};
type PickerAnswer = { selected: string[]; freeText: string | null; skipped: boolean };
type ChatRow = { id: string; title: string; source: string };
type LogRow = { type: string; text?: string; told?: boolean };

interface Turn {
  deltas: Delta[];
  text: string;
}

interface Picker {
  call: ToolCall;
  questions: Question[];
  text: string;
}

interface EditorTool {
  type: "function";
  function: { name: string; parameters: Json };
}

interface PersonalServer {
  project: Project;
  server: Awaited<ReturnType<typeof startServer>>;
}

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

const result = (sessionId: string, text: string, structured?: Json, costUsd = 0): BrainResult =>
  newBrainResult({ sessionId, text, structured: structured ?? null, costUsd });

const realDir = (): string => realpathSync.native(tmpDir());

interface Held {
  url: string;
  headers: Record<string, string>;
  body: CompletionBody;
  call: ToolCall;
}
const held = new Map<string, Held>();
const answered = new Set<string>();
const reading: Promise<unknown>[] = [];

const post = async (
  url: string,
  route: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> => {
  const sent = body as Partial<CompletionBody>;
  for (const message of sent.messages ?? []) {
    if (message.role === "tool" && message.tool_call_id !== undefined) {
      held.delete(message.tool_call_id);
      answered.add(message.tool_call_id);
    }
  }
  const response = await fetch(url + route, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (route === "/v1/chat/completions" && sent.stream === true) {
    reading.push(
      response
        .clone()
        .text()
        .then((text) => {
          for (const chunk of chunksOf(text)) {
            for (const call of chunk.choices[0]?.delta?.tool_calls ?? []) {
              if (!answered.has(call.id))
                held.set(call.id, { url, headers, body: sent as CompletionBody, call });
            }
          }
        })
        .catch(() => {}),
    );
  }
  return response;
};

async function shut(server: { close(): Promise<void> }): Promise<void> {
  await Promise.allSettled(reading.splice(0));
  for (const [id, heldCall] of [...held]) {
    held.delete(id);
    const release = [
      ...heldCall.body.messages,
      { role: "assistant", content: "", tool_calls: [heldCall.call] },
      { role: "tool", tool_call_id: id, content: "the test ended" },
    ];
    try {
      const response = await post(
        heldCall.url,
        "/v1/chat/completions",
        { ...heldCall.body, messages: release },
        heldCall.headers,
      );
      await response.text();
    } catch {}
  }
  await server.close();
}

const chunksOf = (text: string): Chunk[] =>
  text
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)));

const said = (chunks: Chunk[]): string =>
  chunks.map((c) => c.choices[0]?.delta?.content ?? "").join("");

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

const last = (questions: Question[]): Question => questions[questions.length - 1];

const editorTool = (name: string): EditorTool => ({
  type: "function",
  function: { name, parameters: {} },
});

async function personalServer(): Promise<PersonalServer> {
  const { app, project } = personalApp(realpathSync.native(tmpDir()), new FakeBrain());
  const server = await startServer(app);
  return { project, server };
}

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

test("test_chat_completions_streams_one_lobby_turn_and_an_editor_that_names_its_workspace_gets_that_repo", async (context: TestContext) => {
  await context.test("chat completions streams one lobby turn", async () => {
    freshHome();
    const folder = realDir();
    const brain = new FakeBrain(
      result("s-route", "", ROUTE),
      result("s-dev", "Chào!", undefined, 0.001),
    );
    const { app } = personalApp(folder, brain, { repo: folder });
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
      let response = await post(server.url, complete, body);
      assert.equal(response.status, 200);
      const events = (await response.text())
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data: "))
        .map((line) => line.slice(6));
      assert.equal(events.at(-1), "[DONE]");
      const chunks = events.slice(0, -1).map((e) => JSON.parse(e));
      assert.ok(
        said(chunks).includes("Chào!") && chunks.at(-1).choices[0].finish_reason === "stop",
      );
      assert.equal(brain.requests[0].instruction, "xin chào", "last user message only");
      assert.equal(brain.requests[0].effort, "low");
      response = await post(server.url, complete, { ...body, stream: false });
      assert.equal(response.status, 200, "non-stream shape");
      assert.equal(((await response.json()) as Completion).choices[0].message.role, "assistant");
      const command = { ...body, stream: false, messages: [{ role: "user", content: "/status" }] };
      response = await post(server.url, complete, command);
      assert.ok(
        ((await response.json()) as Completion).choices[0].message.content.includes(
          "loggedIn: True",
        ),
        "A /command from the editor runs in its chat and answers there; keys never do.",
      );
      for (const secret of ["/login api sk-ant-x", "here: sk-ant-x"]) {
        command.messages = [{ role: "user", content: secret }];
        assert.equal((await post(server.url, complete, command)).status, 400);
      }
      const other = realDir();
      brain.queue(result("s-route", "", ROUTE), result("s-dev2", "Chào!", undefined, 0.001));
      const environment = `<environment_context>\n* Current working directory: ${other}\n`;
      const conversation = [
        { role: "system", content: environment },
        { role: "user", content: "ở đây" },
      ];
      response = await post(server.url, complete, {
        ...body,
        stream: false,
        messages: conversation,
      });
      assert.equal(response.status, 200);
      assert.ok(
        ((await response.json()) as Completion).choices[0].message.content.includes("Chào!"),
      );
      assert.equal(brain.requests.at(-1)?.cwd, other);
      assert.equal(
        ((await (await fetch(`${server.url}/api/status`)).json()) as StatusBody).repo,
        other,
        "The web UI followed the editor's workspace; the picker switches back.",
      );
      assert.equal(
        ((await (await fetch(`${server.url}/api/status`)).json()) as StatusBody).routines,
        true,
      );
      const chats = (await (await fetch(`${server.url}/api/chats`)).json()) as ChatRow[];
      assert.equal(chats.length, 1);
      const [chat] = chats;
      assert.deepEqual([chat.title, chat.source], ["ở đây", "vscode"], "one chat per conversation");
      const log = (await (
        await fetch(`${server.url}/api/log?channel=${encodeURIComponent(chat.id)}`)
      ).json()) as LogRow[];
      assert.ok(log.map((message) => message.text).includes("Chào!"));
      assert.equal((await post(server.url, "/api/project", { repo: folder })).status, 200);
      assert.equal(
        ((await (await fetch(`${server.url}/api/status`)).json()) as StatusBody).repo,
        folder,
      );
      const titles = ((await (await fetch(`${server.url}/api/chats`)).json()) as ChatRow[]).map(
        (c) => c.title,
      );
      assert.ok(!titles.includes("ở đây"), "the default project's chats are untouched");
    } finally {
      await shut(server);
    }
  });
  await context.test("an image type the api does not take never reaches a request", async () => {
    freshHome();
    const part = (type: string): { type: string; image_url: { url: string } } => ({
      type: "image_url",
      image_url: { url: `data:${type};base64,AAAA` },
    });
    const messages = [
      { role: "user", content: [part("image/bmp"), part("image/png"), part("image/heic")] },
    ];
    assert.deepEqual(images(messages), [{ mediaType: "image/png", data: "AAAA" }]);
  });
  await context.test(
    "an editor request with tools that is not a list is an ordinary chat",
    async () => {
      freshHome();
      const { server } = await personalServer();
      try {
        for (const tools of [false, 0, "", null, {}]) {
          const response = await fetch(`${server.url}/v1/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              stream: true,
              tools,
              messages: [{ role: "user", content: "/telegram" }],
            }),
          });
          assert.equal(response.status, 200, JSON.stringify(tools));
        }
      } finally {
        await shut(server);
      }
    },
  );
});

test("test_agent_mode_runs_tools_in_the_editor_and_a_message_typed_meanwhile_steers_it", async (context: TestContext) => {
  await context.test("agent mode runs tools in the editor across requests", async () => {
    freshHome();
    const folder = realDir();
    const brain = new EditorBrain();
    const { app } = personalApp(folder, brain, { repo: folder });
    const server = await startServer(app);
    try {
      const complete = "/v1/chat/completions";
      const ask = [{ role: "user", content: "đọc a.py" }];
      const body = {
        stream: true,
        tools: [editorTool("read_file"), editorTool("run_in_terminal")],
        messages: ask,
      };
      const chunks = async (response: Response): Promise<Chunk[]> => {
        assert.equal(response.status, 200);
        return chunksOf(await response.text());
      };

      const first = await chunks(await post(server.url, complete, body));
      const withCalls = first.find((c) => "tool_calls" in c.choices[0].delta);
      assert.ok(withCalls);
      const [call, ...more] = withCalls.choices[0].delta.tool_calls ?? [];
      assert.equal(more.length, 0);
      assert.equal(call.function.name, "read_file");
      assert.deepEqual(JSON.parse(call.function.arguments), { filePath: "a.py" });
      assert.equal(first.at(-1)?.choices[0].finish_reason, "tool_calls");
      const developer = brain.requests.at(-1) as BrainRequest;
      assert.deepEqual(
        developer.functions.map((f) => f.name),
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
      );
      assert.deepEqual(
        developer.tools,
        ["WebSearch", "WebFetch", "Agent", "SendMessage"],
        "every built-in file tool off; the crew borrows them too",
      );
      assert.deepEqual(
        developer.subagents.map((s) => s.tools),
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
      assert.equal(brain.requests.length, 2, "the same turn went on: no new lobby turn");
      const response = await post(server.url, complete, { ...body, messages: [...ask, ...reply] });
      assert.ok(
        response.status === 410 && brain.requests.length === 2,
        "A result for a turn that is gone is refused, not re-run as a new turn.",
      );
    } finally {
      await shut(server);
    }
  });
  await context.test("a message typed while the agent works in vscode steers it", async () => {
    freshHome();
    const folder = realDir();
    const brain = new SteeredBrain();
    const { app } = personalApp(folder, brain, { repo: folder });
    const server = await startServer(app);
    try {
      const tools = [editorTool("read_file")];
      const turn = async (messages: Message[]): Promise<Chunk[]> => {
        const response = await post(server.url, "/v1/chat/completions", {
          stream: true,
          tools,
          messages,
        });
        return chunksOf(await response.text());
      };

      const steer = async (ask: string, results: string[], text: string): Promise<string> => {
        const asked = [{ role: "user", content: ask }];
        const first = (await turn(asked)).find((c) => "tool_calls" in c.choices[0].delta);
        assert.ok(first);
        const [call] = first.choices[0].delta.tool_calls ?? [];
        const sent = { role: "assistant", content: "", tool_calls: [call] };
        const ran = results.map((output) => ({
          role: "tool",
          tool_call_id: call.id,
          content: output,
        }));
        const then = await turn([...asked, sent, ...ran, { role: "user", content: text }]);
        assert.equal(then.at(-1)?.choices[0].finish_reason, "stop");
        return said(then);
      };

      assert.ok(
        (await steer("đọc a.py", ["print(1)"], "dùng tab nhé")).includes(
          "saw print(1); heard dùng tab nhé",
        ),
      );
      assert.equal(brain.requests.length, 2, "router + developer: the same turn went on");
      const chatIds = ((await (await fetch(`${server.url}/api/chats`)).json()) as ChatRow[]).map(
        (c) => c.id,
      );
      assert.equal(chatIds.length, 1);
      const log = (await (
        await fetch(`${server.url}/api/log?channel=${encodeURIComponent(chatIds[0])}`)
      ).json()) as LogRow[];
      const human = log
        .filter((message) => message.type === "human")
        .map((message) => [message.text, message.told ?? null]);
      assert.deepEqual(human, [
        ["đọc a.py", null],
        ["dùng tab nhé", true],
      ]);

      const requests = (): number => brain.requests.length;
      const cancelled = await steer("đọc b.py", [], "thôi");
      assert.ok(
        cancelled.includes("saw no result came back: the human sent a new message instead"),
      );
      assert.ok(cancelled.includes("heard thôi") && requests() === 4);
    } finally {
      await shut(server);
    }
  });
});

test("test_a_gate_in_agent_mode_is_answered_in_vscodes_question_picker", async (context: TestContext) => {
  await context.test("a gate in agent mode is answered in vscodes question picker", async () => {
    freshHome();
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
    const folder = realDir();
    const { app, project } = personalApp(folder, brain, { repo: folder });
    const server = await startServer(app);
    try {
      const ask = [{ role: "user", content: "<userRequest>build a login API</userRequest>" }];
      const body = {
        stream: true,
        tools: [editorTool("read_file"), editorTool(ASK_TOOL)],
        messages: ask,
      };

      const turn = async (messages: Message[]): Promise<Turn> => {
        const response = await post(server.url, "/v1/chat/completions", { ...body, messages });
        const deltas = chunksOf(await response.text())
          .filter((c) => c.choices.length > 0)
          .map((c) => c.choices[0].delta);
        return { deltas, text: deltas.map((d) => d.content ?? "").join("") };
      };

      const picker = async (messages: Message[]): Promise<Picker> => {
        const { deltas, text } = await turn(messages);
        const withCalls = deltas.find((d) => "tool_calls" in d);
        assert.ok(withCalls);
        const [call, ...more] = withCalls.tool_calls ?? [];
        assert.equal(more.length, 0);
        assert.equal(call.function.name, ASK_TOOL);
        return { call, questions: JSON.parse(call.function.arguments).questions, text };
      };

      const reply = (call: ToolCall, answers: Record<string, PickerAnswer>): Message[] => [
        { role: "assistant", content: "", tool_calls: [call] },
        { role: "tool", tool_call_id: call.id, content: JSON.stringify({ answers }) },
      ];

      const answer = (
        call: ToolCall,
        questions: Question[],
        picked: string[],
        picks: string[] = [],
      ): Message[] => {
        const answers: Record<string, PickerAnswer> = {};
        picks.forEach((pick, index) => {
          answers[questions[index].header] = { selected: [pick], freeText: null, skipped: false };
        });
        answers[last(questions).header] = {
          selected: picked,
          freeText: null,
          skipped: picked.length === 0,
        };
        return reply(call, answers);
      };

      const why = (call: ToolCall, questions: Question[], text: string | null): Message[] => {
        assert.equal(questions.length, 1);
        const [asked] = questions;
        assert.ok(!("options" in asked), "a text box only");
        return reply(call, {
          [asked.header]: { selected: [], freeText: text, skipped: text === null },
        });
      };

      const feature = (featureId: string): ReturnType<Project["orch"]["feature"]> =>
        project.orch.feature(featureId);
      let { call, questions, text } = await picker(ask);
      const [featureId, ...rest] = project.orch.featureIds();
      assert.equal(rest.length, 0);
      assert.ok(text.includes(`Gate \`spec\` · ${featureId}`) && !text.includes("/approve"));
      assert.equal(questions[0].question, "Auth?");
      assert.deepEqual(questions[0].options?.[0], { label: "session", recommended: true });
      assert.deepEqual(
        last(questions).options?.map((option) => option.label),
        ["Approve", "Reject"],
      );
      assert.equal(questions.length, 2);
      let conversation = [...ask, ...answer(call, questions, ["Approve"], ["JWT"])];
      ({ call, questions, text } = await picker(conversation));
      assert.ok(
        feature(featureId).state === State.PLAN_GATE &&
          text.includes(`Gate \`plan\` · ${featureId}`),
        "Approve, picking the option the BA did not recommend: the spec carries the answer.",
      );
      assert.equal(feature(featureId).spec?.questions[0].answer, "JWT");
      assert.ok(
        brain.requests.at(-1)?.instruction.includes('"answer": "JWT"'),
        "the tech-lead plans with it",
      );
      const planned = brain.requests.length;
      conversation = [...conversation, ...answer(call, questions, ["Reject"])];
      ({ call, questions } = await picker(conversation));
      conversation = [...conversation, ...why(call, questions, null)];
      ({ call, questions } = await picker(conversation));
      assert.deepEqual(
        last(questions).options?.map((option) => option.label),
        ["Approve", "Reject"],
      );
      assert.ok(brain.requests.length === planned && feature(featureId).state === State.PLAN_GATE);
      conversation = [...conversation, ...answer(call, questions, ["Reject"])];
      ({ call, questions } = await picker(conversation));
      conversation = [...conversation, ...why(call, questions, "add logout")];
      ({ call, questions, text } = await picker(conversation));
      assert.ok(text.includes(`feature ${featureId} plan rejected: add logout`));
      assert.ok(
        brain.requests.at(-1)?.instruction.includes("add logout"),
        "the tech-lead replans with it",
      );
      ({ text } = await turn([...conversation, ...answer(call, questions, [])]));
      assert.ok(
        text.includes("gate still waiting") && feature(featureId).state === State.PLAN_GATE,
        "skipped",
      );
    } finally {
      await shut(server);
    }
  });
  await context.test("a picker answer while the flow is off says only that it is off", async () => {
    freshHome();
    const brain = new FakeBrain(
      result("s-route", "", { ...ROUTE, flow: "start" }),
      result("s-ba", "", SPEC, 0.1),
    );
    const folder = realDir();
    const { app, project } = personalApp(folder, brain, { repo: folder });
    const server = await startServer(app);
    try {
      const ask = [{ role: "user", content: "<userRequest>build a login API</userRequest>" }];
      const turn = async (messages: Message[]): Promise<Turn> => {
        const response = await post(server.url, "/v1/chat/completions", {
          stream: true,
          tools: [editorTool("read_file"), editorTool(ASK_TOOL)],
          messages,
        });
        const deltas = chunksOf(await response.text())
          .filter((c) => c.choices.length > 0)
          .map((c) => c.choices[0].delta);
        return { deltas, text: deltas.map((d) => d.content ?? "").join("") };
      };
      const { deltas } = await turn(ask);
      const [call] = deltas.find((d) => "tool_calls" in d)?.tool_calls ?? [];
      const [featureId] = project.orch.featureIds();
      const questions = JSON.parse(call.function.arguments).questions as Question[];
      project.settings.setFlows(false);
      const answers = {
        [last(questions).header]: { selected: ["Approve"], freeText: null, skipped: false },
      };
      const { text } = await turn([
        ...ask,
        { role: "assistant", content: "", tool_calls: [call] },
        { role: "tool", tool_call_id: call.id, content: JSON.stringify({ answers }) },
      ]);
      assert.ok(text.includes(FLOWS_OFF));
      assert.ok(!text.includes(`feature ${featureId} ${FLOWS_OFF}`));
      assert.equal(project.orch.feature(featureId).state, State.SPEC_GATE);
    } finally {
      await shut(server);
    }
  });
});

test("test_company_server_keeps_users_apart_and_its_own_disk_out_of_reach", async () => {
  const brain = new EditorBrain();
  const users = new Users(path.join(homeDir(), "users.json"));
  const alice = users.add("alice", true);
  const bob = users.add("bob");
  assert.ok(
    !readFileSync(path.join(homeDir(), "users.json"), "utf-8").includes("hc_"),
    "hashes only",
  );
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
    const body = {
      stream: true,
      tools: [editorTool("read_file"), editorTool("run_in_terminal")],
      messages: ask,
    };
    const key = (userKey: string): Record<string, string> => ({
      authorization: `Bearer ${userKey}`,
    });
    const complete = (userKey: string, sent: unknown): Promise<Response> =>
      post(server.url, "/v1/chat/completions", sent, key(userKey));
    const chunks = async (response: Response): Promise<Chunk[]> => {
      assert.equal(response.status, 200);
      return chunksOf(await response.text());
    };
    const getJson = async <Body>(
      route: string,
      headers: Record<string, string> = {},
    ): Promise<Body> => (await fetch(server.url + route, { headers })).json() as Promise<Body>;

    assert.equal((await post(server.url, "/v1/chat/completions", body)).status, 401);
    assert.equal((await complete("hc_wrong", body)).status, 401);
    assert.equal((await fetch(`${server.url}/api/chats`)).status, 401);

    const first = await chunks(await complete(alice, body));
    const withCalls = first.find((c) => "tool_calls" in c.choices[0].delta);
    assert.ok(withCalls);
    const [call] = withCalls.choices[0].delta.tool_calls ?? [];
    let developer = brain.requests.at(-1) as BrainRequest;
    assert.deepEqual(
      developer.tools,
      ["WebSearch", "WebFetch", "Agent", "SendMessage"],
      "WebFetch: refused by the brain itself here (`disk: false`)",
    );
    assert.deepEqual(
      developer.functions.map((f) => f.name),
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
      "the editor's tools, then the memory's",
    );
    for (const prompt of [developer.systemPrompt, ...developer.subagents.map((s) => s.prompt)]) {
      assert.ok(
        prompt.includes("`C:\\Users\\dev\\app`") && prompt.includes("current OS is: Windows"),
      );
    }
    assert.equal(
      developer.cwd,
      path.join(homeDir(), "users", "alice", "projects", "C-Users-dev-app", "cwd"),
    );
    assert.equal(readdirSync(developer.cwd).length, 0);

    const reply = [
      { role: "assistant", content: "", tool_calls: [call] },
      { role: "tool", tool_call_id: call.id, content: "print(1)" },
    ];
    assert.equal(
      (await complete(bob, { ...body, messages: [...ask, ...reply] })).status,
      410,
      "Bob, same folder name and same words: his own project; Alice's call is not his.",
    );
    const then = await chunks(await complete(alice, { ...body, messages: [...ask, ...reply] }));
    assert.ok(said(then).includes("saw print(1)"));
    assert.equal((await getJson<ChatRow[]>("/api/chats", key(alice))).length, 1);
    assert.deepEqual(await getJson("/api/chats", key(bob)), []);
    const status = await getJson<StatusBody>("/api/status", key(alice));
    assert.ok(status.repo === "C:\\Users\\dev\\app" && status.repo === status.repos[0]);

    for (const nothing of [
      { stream: true, messages: ask },
      { stream: false, messages: ask },
    ]) {
      assert.equal(
        (await complete(bob, nothing)).status,
        200,
        "Nothing lent (Ask mode; a request that cannot carry tool calls): no file tool at all.",
      );
      developer = brain.requests.at(-1) as BrainRequest;
      assert.deepEqual(developer.tools, ["WebSearch", "WebFetch", "Agent", "SendMessage"]);
      assert.deepEqual(
        developer.functions.map((f) => f.name),
        ["recall", "search_chats", "read_pdf", "show_figure"],
      );
      assert.deepEqual(
        developer.subagents.map((s) => s.tools),
        [[], []],
      );
      assert.ok(developer.systemPrompt.includes("no tool to reach it"));
    }

    const command = async (userKey: string, text: string): Promise<string> => {
      const sent = { stream: false, messages: [{ role: "user", content: text }] };
      return ((await (await complete(userKey, sent)).json()) as Completion).choices[0].message
        .content;
    };

    assert.ok((await command(bob, "/settings")).includes("admin"));
    assert.ok(!(await command(alice, "/settings")).includes("admin"));
    assert.equal(
      (await post(server.url, "/api/session", { key: "hc_wrong" })).status,
      401,
      "The web UI signs in with the same key, kept in a cookie (EventSource sends no header).",
    );
    const login = await post(server.url, "/api/session", { key: alice });
    assert.equal(login.status, 200);
    const [setCookie] = login.headers.getSetCookie();
    assert.ok(setCookie.includes("HttpOnly") && setCookie.includes("SameSite=strict"));
    const cookie = { cookie: setCookie.split(";")[0] };
    const signedInUser = await getJson<StatusBody>("/api/status", cookie);
    assert.deepEqual(
      [signedInUser.user, signedInUser.admin, signedInUser.repo],
      ["alice", true, "C:\\Users\\dev\\app"],
    );
    assert.equal(signedInUser.routines, false, "a company server has none: the web hides the tab");
    const out = await fetch(`${server.url}/api/session`, { method: "DELETE", headers: cookie });
    assert.equal(out.status, 200);
    assert.ok(out.headers.getSetCookie()[0].includes("Max-Age=0"), "the browser drops the cookie");
    assert.equal((await fetch(`${server.url}/api/status`)).status, 401);
    users.remove("bob");
    assert.equal((await complete(bob, body)).status, 401);
  } finally {
    await shut(server);
  }
});
