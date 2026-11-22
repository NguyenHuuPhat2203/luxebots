import assert from "node:assert/strict";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";
import { sleep } from "../src/aio.ts";
import { FakeBrain } from "../src/brain.ts";
import { type BrainRequest, newBrainResult } from "../src/domain.ts";
import { home } from "../src/home.ts";
import { Inbox } from "../src/inbox.ts";
import type { ChatBridge } from "../src/ui/chat_bridge.ts";
import { images } from "../src/ui/editor_messages.ts";
import { Bridge, toolkit } from "../src/ui/editor_tools.ts";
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

/** The effort the lobby's developer runs with when the web request names `effort`. */
async function developerEffort(effort: unknown): Promise<string> {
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
      body: JSON.stringify({ text: "hi", effort }),
    });
    assert.equal(res.status, 200);
    await project.orch.waitIdle();
  } finally {
    await server.close();
  }
  return brain.requests[1]?.effort ?? "no developer request";
}

test("test_a_web_request_naming_an_effort_that_does_not_exist_leaves_it_to_the_router", async () => {
  assert.equal(await developerEffort("turbo"), "medium"); // the router's pick, not "turbo"
  assert.equal(await developerEffort("auto"), "medium");
  assert.equal(await developerEffort("high"), "high");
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
      ["POST", "/api/features/abc/decide"],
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
async function lentFor(mode: string | undefined, env?: string) {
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
  for (const mode of ["mcp", "wrap"]) {
    const ask = toolkit(new Bridge(), [], mode);
    assert.ok(ask?.readonly && ask.functions.length === 0, mode); // Ask mode
  }
});
