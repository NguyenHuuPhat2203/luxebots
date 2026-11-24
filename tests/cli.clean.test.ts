import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { PassThrough } from "node:stream";
import { mock, test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { type ChatArgs, chat, editorToolsOf, main } from "../src/cli.ts";
import { newBrainResult } from "../src/domain.ts";
import { home } from "../src/home.ts";
import { IT } from "../src/roster.ts";
import type { App } from "../src/ui/server.ts";
import { Users } from "../src/users.ts";
import { companyApp, personalApp, startServer, tmpDir, withEnv } from "./helpers.ts";

/** What `main` printed (stdout, stderr) and the exit code it answered, with the console held. */
async function run(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const log = mock.method(console, "log", (...a: unknown[]) => void out.push(a.join(" ")));
  const error = mock.method(console, "error", (...a: unknown[]) => void err.push(a.join(" ")));
  try {
    const code = await main(argv);
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    log.mock.restore();
    error.mock.restore();
  }
}

test("test_user_add_shows_the_key_once_and_list_and_remove_follow_it", async () => {
  const added = await run("user", "add", "alice", "--admin");
  assert.equal(added.code, 0);
  assert.match(added.out, /^alice: hc_\S+\nShown once\./);
  const key = /alice: (hc_\S+)/.exec(added.out)?.[1] ?? "";
  assert.ok(new Users(path.join(home(), "users.json")).who(key)?.admin);

  await run("user", "add", "bob");
  assert.equal((await run("user", "list")).out, "alice (admin)\nbob");
  assert.equal((await run("user", "remove", "bob")).out, "removed");
  assert.equal((await run("user", "remove", "bob")).out, "no user bob");
  assert.equal((await run("user", "list")).out, "alice (admin)");
});

test("test_wrong_arguments_print_the_usage_and_exit_2", async () => {
  const cases: [string[], RegExp][] = [
    [["user", "add"], /user add needs a name/],
    [["user", "add", "Bad Name"], /name: lowercase letters/],
    [["user", "frobnicate"], /argument action: invalid choice: 'frobnicate'/],
    [["user"], /argument action: invalid choice: ''/],
    [["--port", "eighty"], /argument --port: invalid int value: 'eighty'/],
    [["launch"], /argument cmd: invalid choice: 'launch'/],
    [["--nope"], /nope/],
    [["serve"], /no users yet: luxebots user add <name> --admin/],
    [["import"], /argument cmd: invalid choice: 'import' \(choose from 'serve', 'user', 'chat'\)/],
    [
      ["chat", "--effort", "turbo"],
      /argument --effort: invalid choice: 'turbo' \(choose from 'low', 'medium', 'high'\)/,
    ],
  ];
  for (const [argv, message] of cases) {
    const r = await run(...argv);
    assert.equal(r.code, 2, argv.join(" "));
    assert.match(r.err, /^usage: luxebots/, argv.join(" "));
    assert.match(r.err, message, argv.join(" "));
    assert.equal(r.out, "", argv.join(" "));
  }
});

test("test_help_prints_the_usage_and_exits_0", async () => {
  const r = await run("--help");
  assert.equal(r.code, 0);
  assert.match(r.out, /^usage: luxebots/);
  assert.match(
    r.out,
    /\n {7}luxebots chat \[--port PORT\] \[--continue\] \[--model MODEL\] \[--effort EFFORT\] \[-p TEXT\]/,
  );
});

test("test_an_editor_tools_mode_that_is_none_of_the_three_is_a_usage_error_naming_them", async () => {
  await run("user", "add", "alice", "--admin");
  for (const bad of ["warp", "MCP"]) {
    const r = await withEnv({ LUXEBOTS_EDITOR_TOOLS: bad }, () => run("serve", "--port", "0"));
    assert.equal(r.code, 2, JSON.stringify(bad));
    assert.match(r.err, /^usage: luxebots/);
    assert.match(
      r.err,
      new RegExp(
        `LUXEBOTS_EDITOR_TOOLS: invalid choice: '${bad}' \\(choose from 'mcp', 'wrap', 'native'\\)`,
      ),
    );
    assert.equal(r.out, "");
  }
});

test("test_an_empty_editor_tools_variable_counts_as_unset", () => {
  assert.equal(editorToolsOf(""), undefined);
  assert.equal(editorToolsOf("wrap"), "wrap");
});

// ---- luxebots chat -------------------------------------------------------------------------

const ROUTE = {
  department: IT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

/** A port nothing listens on. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await once(probe.listen(0, "127.0.0.1"), "listening");
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** `chat` in print mode on streams that are written to a string; `build` makes the app when nothing answers. */
async function printChat(port: number, build: () => App, args: Partial<ChatArgs> = {}) {
  const seen = { out: "", err: "" };
  const out = new PassThrough().on("data", (d) => (seen.out += d));
  const err = new PassThrough().on("data", (d) => (seen.err += d));
  const code = await chat(
    { port, resume: false, print: "hello", ...args },
    { input: new PassThrough(), output: out, err, env: {}, cwd: tmpDir(), build },
  );
  return { code, ...seen };
}

const reply = (text: string) =>
  new FakeBrain(
    newBrainResult({ session_id: "s-r", text: "", structured: ROUTE }),
    newBrainResult({ session_id: "s-dev", text }),
  );

test("test_chat_builds_the_app_here_on_a_port_nothing_answers_on_and_stops_it_on_exit", async () => {
  const port = await freePort();
  let built = 0;
  const r = await printChat(port, () => {
    built++;
    return personalApp(tmpDir(), reply("from the app built here")).app;
  });
  assert.equal(r.code, 0);
  assert.equal(built, 1);
  assert.match(r.out, /from the app built here/);
  assert.match(r.err, new RegExp(`nothing answered on port ${port}: the app runs here`));
  await assert.rejects(fetch(`http://127.0.0.1:${port}/api/status`)); // stopped: the port is free again
});

test("test_chat_uses_the_server_that_answers_and_builds_nothing", async () => {
  const { app } = personalApp(tmpDir(), reply("from the server that runs"));
  const server = await startServer(app);
  try {
    let built = 0;
    const r = await printChat(Number(new URL(server.url).port), () => {
      built++;
      return personalApp(tmpDir(), new FakeBrain()).app;
    });
    assert.equal(r.code, 0);
    assert.equal(built, 0);
    assert.match(r.out, /from the server that runs/);
    assert.equal(r.err, "");
    assert.equal((await fetch(`${server.url}/api/status`)).status, 200); // and leaves it running
  } finally {
    await server.close();
  }
});

test("test_chat_says_a_company_server_is_not_supported_yet_and_exits_1", async () => {
  const users = new Users(path.join(tmpDir(), "users.json"));
  users.add("alice");
  const server = await startServer(companyApp(users).app);
  try {
    const r = await printChat(Number(new URL(server.url).port), () =>
      assert.fail("it builds nothing"),
    );
    assert.equal(r.code, 1);
    assert.match(r.err, /is a company server, which is not supported yet/);
    assert.equal(r.out, "");
  } finally {
    await server.close();
  }
});

test("test_chat_refuses_a_port_where_something_else_answers", async () => {
  const other = createServer((_req, res) => {
    res.writeHead(404);
    res.end("no");
  });
  await once(other.listen(0, "127.0.0.1"), "listening");
  try {
    const { port } = other.address() as AddressInfo;
    const r = await printChat(port, () => assert.fail("it builds nothing"));
    assert.equal(r.code, 1);
    assert.match(r.err, /is not a luxebots server \(HTTP 404\)/);
  } finally {
    other.close();
  }
});

test("test_chat_says_when_it_cannot_listen_on_the_port_it_found_free", async () => {
  const port = await freePort();
  const busy = createServer();
  const r = await printChat(port, () => {
    // the port is taken between the probe and the listen
    busy.listen(port, "127.0.0.1");
    return personalApp(tmpDir(), new FakeBrain()).app;
  });
  busy.close();
  assert.equal(r.code, 1);
  assert.match(r.err, /cannot listen on port/);
});
