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
import { type BrainRequest, type HarnessTool, newBrainResult } from "../src/core/domain.ts";
import { NEVER_REFUSED } from "../src/repo/checks.ts";
import { EditorCallRelay, type EditorTools, toolkitFor } from "../src/server/editor/tools.ts";
import { sleep } from "../src/std/aio.ts";
import { personalApp, startServer, temporaryFolder, withEnv } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const ROUTE: Record<string, string | boolean> = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

interface OfferedTool {
  type: string;
  function: { name: string; parameters: Record<string, never> };
}

const functionTool = (name: string): OfferedTool => ({
  type: "function",
  function: { name, parameters: {} },
});
const OFFERED = ["read_file", "run_in_terminal", "replace_string_in_file", "create_file"];
const MEMORY = ["recall", "remember", "forget", "search_chats", "read_pdf", "show_figure"];

interface Lent {
  functions: string[];
  tools: readonly string[];
}

type Writes = HarnessTool["writes"];

async function lentFor(mode: EditorTools | undefined, env?: string): Promise<Lent> {
  const dir = realpathSync.native(temporaryFolder());
  const brain = new FakeBrain(
    newBrainResult({ sessionId: "s-route", text: "", structured: ROUTE }),
    newBrainResult({ sessionId: "s-dev", text: "done" }),
  );
  const { app } = personalApp(dir, brain, { repo: dir, editorTools: mode });
  const server = await startServer(app);
  try {
    const body = {
      stream: true,
      tools: OFFERED.map(functionTool),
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
    return { functions: dev.access.functions.map((f) => f.name), tools: dev.access.tools };
  } finally {
    await server.close();
  }
}

test("test_the_editor_lends_reads_together_and_edits_one_at_a_time_and_names_the_file_they_write", () => {
  {
    freshHome();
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
    const kit = toolkitFor({ relay: new EditorCallRelay(), tools: offered, mode: "mcp" });
    assert.ok(kit !== null);
    assert.deepEqual(Object.fromEntries(kit.functions.map((f) => [f.name, f.readOnly])), {
      read_file: true,
      grep_search: true,
      list_dir: true,
      get_errors: true,
      replace_string_in_file: false,
      create_file: false,
      run_in_terminal: false,
    });
  }
  assert.equal(
    toolkitFor({ relay: new EditorCallRelay(), tools: OFFERED.map(functionTool), mode: "native" }),
    null,
  );
  for (const mode of ["mcp", "wrap"] as const) {
    const ask = toolkitFor({ relay: new EditorCallRelay(), tools: [], mode: mode });
    assert.ok(ask?.lendsNoWriters && ask.functions.length === 0, mode);
  }
  {
    freshHome();
    const writesIn = (mode: EditorTools, offered: string[]): ((name: string) => Writes) => {
      const kit = toolkitFor({
        relay: new EditorCallRelay(),
        tools: offered.map(functionTool),
        mode: mode,
      });
      return (name: string): Writes => kit?.functions.find((f) => f.name === name)?.writes ?? null;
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
    freshHome();
    const mcp = await lentFor(undefined);
    assert.deepEqual([...mcp.functions].sort(), [...OFFERED, ...MEMORY].sort());
    assert.deepEqual(mcp.tools, ["WebSearch", "WebFetch", "Agent", "SendMessage"]);

    const wrap = await lentFor("wrap");
    assert.deepEqual(wrap.functions, ["vscode_edit", "vscode_write", "run_in_terminal", ...MEMORY]);
    assert.ok(["Read", "Glob", "Grep"].every((t) => wrap.tools.includes(t)));
    assert.ok(!wrap.tools.includes("Edit") && !wrap.tools.includes("Write"));

    const native = await lentFor("native");
    assert.deepEqual([...native.functions].sort(), [...MEMORY, "save_skill"].sort());
    assert.ok(["Read", "Edit", "Write", "Bash"].every((t) => native.tools.includes(t)));
  }
  {
    freshHome();
    const lent = await lentFor("mcp", "native");
    assert.deepEqual([...lent.functions].sort(), [...OFFERED, ...MEMORY].sort());
  }
  {
    freshHome();
    const dir = realpathSync.native(temporaryFolder());
    const file = path.join(dir, "a.txt");
    writeFileSync(file, "one two one", "utf-8");
    const bridge = new EditorCallRelay();
    const offered = OFFERED.map(functionTool);
    const kit = toolkitFor({ relay: bridge, tools: offered, mode: "wrap" });
    assert.ok(kit !== null);
    const tool = (name: string): HarnessTool | undefined =>
      kit.functions.find((f) => f.name === name);
    const editorRuns = (back: string): { name: string; args: unknown } => {
      const [call] = bridge.takeSettled(0);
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
    });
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
    assert.equal(editorRuns("swapped").name, "replace_string_in_file");
    assert.equal(await over, "swapped");
    assert.equal(readFileSync(file, "utf-8"), "one two one");
    assert.deepEqual(kit.replacements, {
      Edit: ["vscode_edit"],
      Write: ["vscode_write"],
      Bash: ["run_in_terminal"],
    });

    const readOnly = toolkitFor({
      relay: new EditorCallRelay(),
      tools: [functionTool("read_file")],
      mode: "wrap",
    });
    assert.ok(readOnly?.lendsNoWriters && readOnly.functions.length === 0);
  }
  {
    freshHome();
    const dir = realpathSync.native(temporaryFolder());
    const repo = path.join(dir, "repo");
    mkdirSync(repo);
    const file = path.join(repo, "a.txt");
    writeFileSync(file, "old\n");
    const chat = "vscode:1";
    const changes = new Changes({
      databaseFile: path.join(dir, "events.db"),
      stateDir: path.join(dir, "state"),
      repoDir: repo,
      host: new FakeChatHumans(),
      refusal: NEVER_REFUSED,
    });
    const bridge = new EditorCallRelay();
    const kit = toolkitFor({ relay: bridge, tools: OFFERED.map(functionTool), mode: "wrap" });
    const server = sdkServer(kit?.functions ?? [], {
      beforeWrite: (file: string): null => {
        changes.beforeWrite(chat, file);
        return null;
      },
    });
    const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.instance.connect(serverEnd), client.connect(clientEnd)]);
    changes.turnBegan(chat);
    const edit = client.callTool({
      name: "vscode_edit",
      arguments: { file_path: file, old_string: "old", new_string: "new" },
    });
    let sent = bridge.takeSettled(0);
    for (let i = 0; sent.length === 0 && i < 400; i++) {
      await sleep(5);
      sent = bridge.takeSettled(0);
    }
    assert.equal(sent.length, 1);
    writeFileSync(file, "new\n");
    bridge.resolve({ [sent[0].id]: "edited" });
    await edit;
    await changes.turnEnded(chat, "done");
    assert.deepEqual(changes.files(chat), ["a.txt"]);
    const [change] = changes.all();
    assert.equal(changes.slipKeyOf(chat), changeKey(change.id));
    assert.ok(
      changes.answer(chat, changeKey(change.id), false, "no")?.note.includes("put back: a.txt"),
    );
    assert.equal(readFileSync(file, "utf-8"), "old\n");
    await client.close();
  }
});

test("test_a_long_answer_reaches_the_editor_whole_in_one_delta_and_a_body_without_messages_is_refused", async () => {
  freshHome();
  const dir: string = realpathSync.native(temporaryFolder());
  const answer: string = "word ".repeat(1000).trim();
  const brain: FakeBrain = new FakeBrain(
    newBrainResult({ sessionId: "s-route", text: "", structured: ROUTE }),
    newBrainResult({ sessionId: "s-dev", text: answer }),
  );
  const { app } = personalApp(dir, brain, { repo: dir });
  const server = await startServer(app);
  const post = (body: object): Promise<Response> =>
    fetch(`${server.url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    const refused: Response = await post({ messages: "hi" });
    assert.equal(refused.status, 400);
    await refused.text();

    const reply: Response = await post({
      stream: true,
      messages: [{ role: "user", content: "hi" }],
    });
    const deltas: string[] = (await reply.text())
      .split("\n")
      .filter((line: string): boolean => line.startsWith("data: {"))
      .map((line: string): string => JSON.parse(line.slice(6)).choices[0]?.delta.content ?? "");
    assert.equal(deltas.filter((delta: string): boolean => delta.includes("word")).length, 1);
    assert.ok(deltas.join("").includes(answer));
  } finally {
    await server.close();
  }
});
