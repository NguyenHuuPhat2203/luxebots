import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { sleep } from "../src/aio.ts";
import { FakeBrain } from "../src/brain.ts";
import { Changes, changeKey } from "../src/changes.ts";
import { sdkServer } from "../src/claude.ts";
import { resolveReal } from "../src/compat.ts";
import { ALIASES, type BrainRequest, newBrainResult } from "../src/domain.ts";
import { home } from "../src/home.ts";
import { Inbox } from "../src/inbox.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import type { ChatBridge } from "../src/ui/chat_bridge.ts";
import { images } from "../src/ui/editor_messages.ts";
import { answered, asPicked, slipQuestion } from "../src/ui/editor_picker.ts";
import { Bridge, type EditorTools, toolkit } from "../src/ui/editor_tools.ts";
import type { SlipMsg } from "../src/wire.ts";
import { personalApp, startServer, tmpDir, withEnv } from "./helpers.ts";

const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

/** The developer's request when the web request says `extra` besides its text (undefined: it never ran). */
async function developerRequest(extra: Record<string, unknown>): Promise<BrainRequest | undefined> {
  const brain = new FakeBrain(
    newBrainResult({ session_id: "s-route", text: "", structured: ROUTE }),
    newBrainResult({ session_id: "s-dev", text: "sure" }),
  );
  const { app, project } = personalApp(realpathSync.native(tmpDir()), brain);
  const server = await startServer(app);
  try {
    const res = await fetch(`${server.url}/api/lobby`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "hi", ...extra }),
    });
    assert.equal(res.status, 200);
    await project.orch.waitIdle();
  } finally {
    await server.close();
  }
  return brain.requests[1];
}

/** The effort the lobby's developer runs with when the web request names `effort`. */
async function developerEffort(effort: unknown): Promise<string> {
  return (await developerRequest({ effort }))?.effort ?? "no developer request";
}

test("test_a_web_request_naming_an_effort_that_does_not_exist_leaves_it_to_the_router", async () => {
  assert.equal(await developerEffort("turbo"), "medium"); // the router's pick, not "turbo"
  assert.equal(await developerEffort("auto"), "medium");
  assert.equal(await developerEffort("high"), "high");
});

test("test_a_web_request_naming_a_model_that_is_no_string_leaves_it_to_the_router", async () => {
  for (const model of [5, ["opus"], { id: "opus" }, true]) {
    const dev = await developerRequest({ model });
    assert.equal(dev?.model, ALIASES.sonnet, JSON.stringify(model)); // the router's pick
  }
  assert.equal((await developerRequest({ model: "opus" }))?.model, "opus");
});

async function personalServer() {
  const { app, project } = personalApp(realpathSync.native(tmpDir()), new FakeBrain());
  const server = await startServer(app);
  return { project, server };
}

test("test_a_body_that_is_not_a_json_object_is_a_400_and_runs_nothing", async () => {
  const { project, server } = await personalServer();
  try {
    const routes: [string, string][] = [
      ["POST", "/api/lobby"],
      ["POST", "/api/project"],
      ["POST", "/api/session"],
      ["PUT", "/api/memory/notes.md"],
      ["POST", "/api/slips/answer"],
      ["POST", "/api/account"],
    ];
    for (const [method, route] of routes) {
      for (const body of ["{broken", "", "[1]", "null", '"text"', "7"]) {
        const r = await fetch(server.url + route, {
          method,
          headers: { "content-type": "application/json" },
          body,
        });
        assert.equal(r.status, 400, `${method} ${route} ${body}`);
        const error = ((await r.json()) as { error: string }).error;
        assert.ok(error.startsWith("the body "), error);
      }
    }
    assert.deepEqual(project.log.load(""), []);
  } finally {
    await server.close();
  }
});

test("test_a_lobby_request_without_text_is_a_400_not_the_word_undefined", async () => {
  const { project, server } = await personalServer();
  try {
    for (const body of [{}, { text: 7 }, { text: null }]) {
      const r = await fetch(`${server.url}/api/lobby`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(r.status, 400);
    }
    assert.deepEqual(project.log.load(""), []);
  } finally {
    await server.close();
  }
});

test("test_a_bot_that_dies_leaves_its_error_in_the_log", async () => {
  const brain = new FakeBrain();
  const boom = new Error("bot died");
  // only `name` and `run` are read here: the other bot idles
  const dies = {
    name: "telegram",
    run: async () => Promise.reject(boom),
  } as unknown as ChatBridge<number>;
  const idles = { name: "discord", run: async () => {} } as unknown as ChatBridge<string>;
  const logged = mock.method(console, "error", () => {});
  const { app } = personalApp(tmpDir(), brain, {
    inbox: (note) => new Inbox(home(), brain, note),
    bots: () => [dies, idles],
  });
  try {
    await app.start();
    await sleep(20);
    assert.ok(logged.mock.calls.some((c) => c.arguments[0] === boom));
  } finally {
    logged.mock.restore();
    await app.stop();
  }
});

test("test_an_editor_request_with_tools_that_is_not_a_list_is_an_ordinary_chat", async () => {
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
    await server.close();
  }
});

test("test_an_image_type_the_api_does_not_take_never_reaches_a_request", () => {
  const part = (type: string) => ({
    type: "image_url",
    image_url: { url: `data:${type};base64,AAAA` },
  });
  const messages = [
    { role: "user", content: [part("image/bmp"), part("image/png"), part("image/heic")] },
  ];
  assert.deepEqual(images(messages), [{ media_type: "image/png", data: "AAAA" }]);
});

const fn = (name: string) => ({ type: "function", function: { name, parameters: {} } });
const OFFERED = ["read_file", "run_in_terminal", "replace_string_in_file", "create_file"];
const MEMORY = ["recall", "remember", "forget"];

/** What the lobby's developer is lent (its functions, and its built-in tools) by an editor offering `OFFERED`. */
async function lentFor(mode: EditorTools | undefined, env?: string) {
  const dir = realpathSync.native(tmpDir());
  const brain = new FakeBrain(
    newBrainResult({ session_id: "s-route", text: "", structured: ROUTE }),
    newBrainResult({ session_id: "s-dev", text: "done" }),
  );
  const { app } = personalApp(dir, brain, { repo: dir, editorTools: mode });
  const server = await startServer(app);
  try {
    const body = {
      stream: true,
      tools: OFFERED.map(fn),
      messages: [{ role: "user", content: "hi" }],
    };
    const res = await withEnv({ LUXEBOTS_EDITOR_TOOLS: env }, () =>
      fetch(`${server.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    assert.equal(res.status, 200);
    await res.text();
    const dev = brain.requests.at(-1) as BrainRequest;
    return { functions: dev.functions.map((f) => f.name), tools: dev.tools };
  } finally {
    await server.close();
  }
}

test("test_the_editor_tools_mode_is_the_endpoints_option_and_wrap_and_native_change_what_is_lent", async () => {
  const mcp = await lentFor(undefined);
  assert.deepEqual([...mcp.functions].sort(), [...OFFERED, ...MEMORY].sort()); // the editor's tools under their own names
  assert.deepEqual(mcp.tools, ["Agent"]); // every built-in file tool off

  const wrap = await lentFor("wrap");
  assert.deepEqual(wrap.functions, ["vscode_edit", "vscode_write", "run_in_terminal", ...MEMORY]);
  assert.ok(["Read", "Glob", "Grep"].every((t) => wrap.tools.includes(t))); // reads stay built-in
  assert.ok(!wrap.tools.includes("Edit") && !wrap.tools.includes("Write"));

  const native = await lentFor("native");
  // the editor's tools are ignored: only the memory's and the skill tool of the harness remain
  assert.deepEqual([...native.functions].sort(), [...MEMORY, "save_skill"].sort());
  assert.ok(["Read", "Edit", "Write", "Bash"].every((t) => native.tools.includes(t)));
});

test("test_the_mode_is_read_once_not_from_the_environment_of_each_request", async () => {
  const lent = await lentFor("mcp", "native");
  assert.deepEqual([...lent.functions].sort(), [...OFFERED, ...MEMORY].sort());
});

test("test_wrap_mode_runs_edit_and_write_as_the_editors_edit_tools", async () => {
  const dir = realpathSync.native(tmpDir());
  const file = path.join(dir, "a.txt");
  writeFileSync(file, "one two one", "utf-8");
  const bridge = new Bridge();
  const offered = OFFERED.map(fn);
  const kit = toolkit(bridge, offered, "wrap");
  assert.ok(kit !== null);
  const tool = (name: string) => kit.functions.find((f) => f.name === name);
  /** The editor runs the one call the tool made, and answers `back`. */
  const editorRuns = (back: string) => {
    const [call] = bridge.take(0);
    bridge.resolve({ [call.id]: back });
    return { name: call.name, args: JSON.parse(call.arguments) };
  };

  const edit = tool("vscode_edit")?.handler({
    file_path: file,
    old_string: "two",
    new_string: "2",
  });
  assert.deepEqual(editorRuns("edited"), {
    name: "replace_string_in_file",
    args: { filePath: file, oldString: "two", newString: "2" },
  });
  assert.equal(await edit, "edited");

  const all = tool("vscode_edit")?.handler({
    file_path: file,
    old_string: "one",
    new_string: "1",
    replace_all: true,
  }); // one call that replaces the whole file: replace_string_in_file takes one occurrence
  assert.deepEqual(editorRuns("replaced"), {
    name: "replace_string_in_file",
    args: { filePath: path.normalize(file), oldString: "one two one", newString: "1 two 1" },
  });
  assert.equal(await all, "replaced");

  const fresh = path.join(dir, "b.txt");
  const created = tool("vscode_write")?.handler({ file_path: fresh, content: "hi" });
  assert.deepEqual(editorRuns("made"), {
    name: "create_file",
    args: { filePath: fresh, content: "hi" },
  });
  assert.equal(await created, "made");
  const over = tool("vscode_write")?.handler({ file_path: file, content: "new" });
  assert.equal(editorRuns("swapped").name, "replace_string_in_file"); // create_file refuses an existing file
  assert.equal(await over, "swapped");
  assert.equal(readFileSync(file, "utf-8"), "one two one"); // the editor writes, not the harness
  assert.deepEqual(kit.swap, {
    Edit: ["vscode_edit"],
    Write: ["vscode_write"],
    Bash: ["run_in_terminal"],
  });

  // without the editor's edit tools there is nothing to wrap: read-only
  const readOnly = toolkit(new Bridge(), [fn("read_file")], "wrap");
  assert.ok(readOnly?.readonly && readOnly.functions.length === 0);
});

test("test_native_mode_lends_nothing_and_no_tools_offered_is_read_only", () => {
  assert.equal(toolkit(new Bridge(), OFFERED.map(fn), "native"), null);
  for (const mode of ["mcp", "wrap"] as const) {
    const ask = toolkit(new Bridge(), [], mode);
    assert.ok(ask?.readonly && ask.functions.length === 0, mode); // Ask mode
  }
});

test("test_the_editors_file_tools_name_the_file_they_write_and_the_others_none", () => {
  const writesIn = (mode: EditorTools, offered: string[]) => {
    const kit = toolkit(new Bridge(), offered.map(fn), mode);
    return (name: string) => kit?.functions.find((f) => f.name === name)?.writes ?? null;
  };
  const mcp = writesIn("mcp", [...OFFERED, "insert_edit_into_file", "create_directory"]);
  for (const name of ["replace_string_in_file", "insert_edit_into_file", "create_file"]) {
    assert.equal(mcp(name)?.({ filePath: "D:/repo/a.ts" }), "D:/repo/a.ts", name);
  }
  for (const name of ["read_file", "run_in_terminal", "create_directory"]) {
    assert.equal(mcp(name), null, name);
  }
  const wrap = writesIn("wrap", OFFERED);
  for (const name of ["vscode_edit", "vscode_write"]) {
    assert.equal(wrap(name)?.({ file_path: "D:/repo/b.ts" }), "D:/repo/b.ts", name);
  }
});

test("test_a_folder_typed_in_the_web_picker_must_be_a_full_path_and_may_keep_its_quotes", async () => {
  const dir = realpathSync.native(tmpDir());
  const other = path.join(dir, "other repo");
  mkdirSync(other);
  const { app } = personalApp(dir, new FakeBrain());
  const server = await startServer(app);
  const pick = (repo: string) =>
    fetch(`${server.url}/api/project`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repo }),
    });
  try {
    const relative = await pick("other repo");
    assert.equal(relative.status, 400);
    assert.deepEqual(await relative.json(), { error: "not a full path: other repo" });
    const missing = await pick(path.join(dir, "nowhere"));
    assert.equal(missing.status, 400);
    const driveless = await pick("\\other repo"); // on Windows, on whatever drive the server is
    assert.deepEqual(await driveless.json(), { error: "not a full path: \\other repo" });
    const pasted = await pick(` "${other}" `); // Explorer's "Copy as path"
    assert.equal(pasted.status, 200);
    const status = (await (await fetch(`${server.url}/api/status`)).json()) as {
      repo: string;
      repos: string[];
    };
    assert.equal(status.repo, other);
    assert.ok(status.repos.includes(other)); // offered by the picker from now on
  } finally {
    await server.close();
  }
});

test("test_a_file_the_editor_writes_for_the_developer_is_in_its_change_and_a_reject_puts_it_back", async () => {
  const dir = realpathSync.native(tmpDir());
  const repo = path.join(dir, "repo");
  mkdirSync(repo);
  const file = path.join(repo, "a.txt");
  writeFileSync(file, "old\n");
  const chat = "vscode:1";
  const changes = new Changes(
    path.join(dir, "events.db"),
    path.join(dir, "state"),
    repo,
    new FakeHumans(),
  );
  const bridge = new Bridge();
  const kit = toolkit(bridge, OFFERED.map(fn), "wrap");
  // what the developer's brain serves its tools from, with the lobby's `before_write`
  const server = sdkServer(kit?.functions ?? [], (f) => changes.keep(chat, f));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" });
  await Promise.all([server.instance.connect(b), client.connect(a)]);
  changes.begin(chat);
  const edit = client.callTool({
    name: "vscode_edit",
    arguments: { file_path: file, old_string: "old", new_string: "new" },
  });
  let sent = bridge.take(0);
  for (let i = 0; sent.length === 0 && i < 400; i++) {
    await sleep(5);
    sent = bridge.take(0);
  }
  assert.equal(sent.length, 1); // the edit reached the editor, its file kept first
  writeFileSync(file, "new\n"); // VS Code runs the edit it was sent
  bridge.resolve({ [sent[0].id]: "edited" });
  await edit;
  await changes.end(chat, "done");
  assert.deepEqual(changes.files(chat), ["a.txt"]);
  const [c] = changes.all();
  assert.equal(changes.asking(chat), changeKey(c.id)); // a slip, as on the web
  assert.ok(changes.answer(chat, changeKey(c.id), false, "no")?.note.includes("put back: a.txt"));
  assert.equal(readFileSync(file, "utf-8"), "old\n");
  await client.close();
});

test("test_the_default_project_is_found_whatever_the_letter_case_of_its_folder", (t) => {
  const dir = realpathSync.native(tmpDir());
  const spelled = path.join(path.dirname(dir), path.basename(dir).toUpperCase(), "Repo Dir");
  mkdirSync(path.join(dir, "Repo Dir"), { recursive: true });
  if (!existsSync(spelled) || realpathSync.native(spelled) !== path.join(dir, "Repo Dir")) {
    return t.skip("needs a case-insensitive file system");
  }
  const { projects, project } = personalApp(dir, new FakeBrain(), { repo: spelled });
  const real = resolveReal(spelled);
  assert.equal(projects.for("", real), project); // the picker's spelling is the default project
  assert.equal(projects.all().length, 1);
  assert.deepEqual(projects.known(""), [real]);
});

test("test_the_screenshot_route_serves_only_a_png_of_a_hex_feature_under_the_shots_folder", async () => {
  const { project, server } = await personalServer();
  try {
    const shots = project.orch.shots as string;
    mkdirSync(path.join(shots, "abc123"), { recursive: true });
    writeFileSync(path.join(shots, "abc123", "home-1.png"), "PNG");
    writeFileSync(path.join(shots, "abc123", "notes.txt"), "text");
    writeFileSync(path.join(shots, "secret.png"), "SECRET"); // a png next to the feature folders
    const get = (id: string, name: string) =>
      fetch(`${server.url}/api/features/${id}/shots/${name}`);

    const ok = await get("abc123", "home-1.png");
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), "PNG");
    for (const [id, name] of [
      ["abc123", "gone.png"], // not there
      ["abc123", "notes.txt"], // not a png
      ["abc123", "HOME-1.png"], // a name the shots never have
      ["abc123", "..%2Fsecret.png"], // out of the feature's folder
      ["ABC123", "home-1.png"], // not a lowercase hex id
      ["zz", "home-1.png"],
      ["..%2F..", "secret.png"],
    ]) {
      const r = await get(id, name);
      assert.equal(r.status, 404, `${id}/${name}`);
      assert.ok(!(await r.text()).includes("SECRET"), `${id}/${name}`);
    }
  } finally {
    await server.close();
  }
});

test("test_the_assets_route_never_leaves_the_assets_folder", async () => {
  const { server } = await personalServer();
  try {
    // each of these is a file that is there: the web UI's package.json and its built page
    for (const out of ["..%2F..%2Fpackage.json", "..%2Findex.html", "%2e%2e%2F..%2Fpackage.json"]) {
      const r = await fetch(`${server.url}/assets/${out}`);
      assert.equal(r.status, 404, out);
      assert.equal(await r.text(), "Not Found");
    }
    assert.equal((await fetch(`${server.url}/assets/nothing-here.js`)).status, 404);
    assert.equal((await fetch(`${server.url}/assets`)).status, 404);
  } finally {
    await server.close();
  }
});

test("test_a_hand_edited_plan_whose_tasks_is_null_is_a_400_not_a_crash", async () => {
  const { server } = await personalServer();
  try {
    const files = {
      id: "a",
      role: "software-engineer",
      instruction: "i",
      depends_on: [],
      files: "a.ts",
    };
    for (const output of [
      { tasks: null },
      { tasks: "x" },
      { tasks: [null] },
      { tasks: [files] },
      {},
    ]) {
      const r = await fetch(`${server.url}/api/slips/answer`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channel: "abc", key: "gate:plan:", approved: true, output }),
      });
      assert.equal(r.status, 400, JSON.stringify(output));
      const error = ((await r.json()) as { error: string }).error;
      assert.ok(error.startsWith("invalid plan: "), error);
    }
  } finally {
    await server.close();
  }
});

test("test_a_hand_edited_spec_of_the_wrong_type_is_a_400_not_a_poisoned_log", async () => {
  const { server } = await personalServer();
  try {
    for (const output of [
      { acceptance_criteria: "abc" },
      { acceptance_criteria: [{}] },
      { user_stories: 3 },
      { user_stories: [{}] },
      { questions: {} },
      { questions: [{ question: "q", options: ["a", "b"], recommended: 5 }] },
      { questions: [{ question: "q", options: [1], recommended: 0 }] },
    ]) {
      const r = await fetch(`${server.url}/api/slips/answer`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channel: "abc", key: "gate:spec:", approved: true, output }),
      });
      assert.equal(r.status, 400, JSON.stringify(output));
      const error = ((await r.json()) as { error: string }).error;
      assert.ok(error.startsWith("invalid spec: "), error);
    }
  } finally {
    await server.close();
  }
});

test("test_an_output_that_is_not_an_object_is_a_400_at_any_gate", async () => {
  const { server } = await personalServer();
  try {
    for (const gate of ["spec", "plan", "change"]) {
      for (const output of [[], [1], "x", 7, true]) {
        const r = await fetch(`${server.url}/api/slips/answer`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ channel: "abc", key: `gate:${gate}:`, approved: true, output }),
        });
        assert.equal(r.status, 400, `${gate} ${JSON.stringify(output)}`);
        const error = ((await r.json()) as { error: string }).error;
        assert.equal(error, "output must be an object");
      }
    }
  } finally {
    await server.close();
  }
});

const SPEC_SLIP: SlipMsg = {
  type: "ask",
  kind: "gate",
  key: "gate:spec:",
  channel: "f1",
  gate: "spec",
  text: "slip",
  task_id: null,
  data: {
    title: "t",
    questions: [
      { question: "Which db?", options: ["sqlite", "postgres"], recommended: 1 },
      { question: "Which port?", options: ["80", "8080"], recommended: 0 },
    ],
  },
};
const picker = (answers: unknown) => JSON.stringify({ answers });

test("test_the_picker_gets_the_spec_questions_with_the_recommended_option_and_then_the_gate", () => {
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
});

test("test_the_pickers_reply_reads_as_a_choice_a_reason_and_answers_or_as_nothing", () => {
  const gate = (selected: unknown, freeText: unknown) =>
    picker({ "f1 · spec": { selected, freeText } });
  const got = asPicked(gate(["Approve"], ""), SPEC_SLIP);
  assert.deepEqual([got?.choice, got?.why], ["Approve", ""]);
  assert.equal(asPicked(gate(["Reject", "Approve"], ""), SPEC_SLIP)?.choice, null); // two picks decide nothing
  assert.equal(asPicked(gate([], "go ahead"), SPEC_SLIP)?.choice, null); // free text is the auto-reply
  assert.equal(asPicked(gate([], "  go ahead \n"), SPEC_SLIP)?.why, "go ahead");
  const why = picker({ "f1 · spec · what to change": { selected: [], freeText: " fewer tests " } });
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
});

test("test_the_humans_picks_become_the_answers_of_the_specs_open_questions", () => {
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
});
