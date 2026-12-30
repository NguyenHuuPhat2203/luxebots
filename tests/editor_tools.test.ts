import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { FakeBrain } from "../src/brains/brain.ts";
import { sdkServer } from "../src/brains/claude_sdk.ts";
import { Changes, changeKey } from "../src/chat/changes.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { type BrainRequest, newBrainResult } from "../src/core/domain.ts";
import { Bridge, type EditorTools, toolkit } from "../src/server/editor/tools.ts";
import { sleep } from "../src/std/aio.ts";
import { personalApp, startServer, tmpDir, withEnv } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

const fn = (name: string) => ({ type: "function", function: { name, parameters: {} } });
const OFFERED = ["read_file", "run_in_terminal", "replace_string_in_file", "create_file"];
const MEMORY = ["recall", "remember", "forget", "search_chats", "read_pdf", "show_figure"]; // the memory's tools, then the owner's look into their other chats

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

test("test_the_editor_lends_reads_together_and_edits_one_at_a_time_and_names_the_file_they_write", () => {
  {
    // the editor lends reads to run together and edits one call at a time
    freshHome();
    // The editor's read tools are lent read-only, so Claude Code runs a message's reads at
    // once and they reach VS Code in one response. Edits and the terminal run one call at a
    // time, and Copilot's batch edit tools are never lent: writes go one by one.
    const names = [
      "read_file",
      "grep_search",
      "list_dir",
      "get_errors",
      "replace_string_in_file",
      "multi_replace_string_in_file",
      "apply_patch",
      "create_file",
      "run_in_terminal",
    ];
    const offered = names.map((n) => ({ type: "function", function: { name: n, parameters: {} } }));
    const kit = toolkit(new Bridge(), offered, "mcp");
    assert.ok(kit !== null);
    assert.deepEqual(Object.fromEntries(kit.functions.map((f) => [f.name, f.read_only])), {
      read_file: true,
      grep_search: true,
      list_dir: true,
      get_errors: true,
      replace_string_in_file: false,
      create_file: false,
      run_in_terminal: false,
    });
  }
  // native mode lends nothing and no tools offered is read only
  assert.equal(toolkit(new Bridge(), OFFERED.map(fn), "native"), null);
  for (const mode of ["mcp", "wrap"] as const) {
    const ask = toolkit(new Bridge(), [], mode);
    assert.ok(ask?.readonly && ask.functions.length === 0, mode); // Ask mode
  }
  {
    // the editors file tools name the file they write and the others none
    freshHome();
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
  }
});

test("test_the_tools_mode_is_the_endpoints_option_and_a_file_the_editor_writes_is_in_the_change", async () => {
  {
    // the editor tools mode is the endpoints option and wrap and native change what is lent
    freshHome();
    const mcp = await lentFor(undefined);
    assert.deepEqual([...mcp.functions].sort(), [...OFFERED, ...MEMORY].sort()); // the editor's tools under their own names
    assert.deepEqual(mcp.tools, ["WebSearch", "WebFetch", "Agent", "SendMessage"]); // every built-in file tool off; the web stays

    const wrap = await lentFor("wrap");
    assert.deepEqual(wrap.functions, ["vscode_edit", "vscode_write", "run_in_terminal", ...MEMORY]);
    assert.ok(["Read", "Glob", "Grep"].every((t) => wrap.tools.includes(t))); // reads stay built-in
    assert.ok(!wrap.tools.includes("Edit") && !wrap.tools.includes("Write"));

    const native = await lentFor("native");
    // the editor's tools are ignored: only the memory's and the skill tool of the harness remain
    assert.deepEqual([...native.functions].sort(), [...MEMORY, "save_skill"].sort());
    assert.ok(["Read", "Edit", "Write", "Bash"].every((t) => native.tools.includes(t)));
  }
  {
    // the mode is read once not from the environment of each request
    freshHome();
    const lent = await lentFor("mcp", "native");
    assert.deepEqual([...lent.functions].sort(), [...OFFERED, ...MEMORY].sort());
  }
  {
    // wrap mode runs edit and write as the editors edit tools
    freshHome();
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
  }
  {
    // a file the editor writes for the developer is in its change and a reject puts it back
    freshHome();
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
      new FakeChatHumans(),
    );
    const bridge = new Bridge();
    const kit = toolkit(bridge, OFFERED.map(fn), "wrap");
    // what the developer's brain serves its tools from, with the lobby's `before_write`
    const server = sdkServer(kit?.functions ?? [], (f) => {
      changes.keep(chat, f);
      return null;
    });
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
  }
});
