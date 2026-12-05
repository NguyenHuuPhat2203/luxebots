import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { PassThrough } from "node:stream";
import { mock, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { IT } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import {
  type ChatArgs,
  chat,
  chatApp,
  editorToolsOf,
  main,
  runSecret,
  shutdown,
} from "../src/cli.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  type Trace,
} from "../src/core/domain.ts";
import { home, projectDir } from "../src/core/home.ts";
import { Secrets } from "../src/core/secrets.ts";
import { Users } from "../src/core/users.ts";
import { abortable } from "../src/std/aio.ts";
import { resolveReal } from "../src/std/compat.ts";
import type { App } from "../src/ui/server.ts";
import {
  ClaimError,
  claimHome,
  dropRecord,
  readRecord,
  writeRecord,
} from "../src/ui/server_record.ts";
import { companyApp, personalApp, startServer, tmpDir, withEnv } from "./support/helpers.ts";
import { Keyboard, Term } from "./support/tui_term.ts";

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
    [
      ["import"],
      /argument cmd: invalid choice: 'import' \(choose from 'serve', 'user', 'secret', 'chat'\)/,
    ],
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
async function printChat(
  port: number | undefined,
  build: () => App,
  args: Partial<ChatArgs> = {},
  fallbackPort?: number,
) {
  const seen = { out: "", err: "" };
  const out = new PassThrough().on("data", (d) => (seen.out += d));
  const err = new PassThrough().on("data", (d) => (seen.err += d));
  const code = await chat(
    { port, resume: false, print: "hello", ...args },
    {
      input: new PassThrough(),
      output: out,
      err,
      env: {},
      cwd: tmpDir(),
      build,
      fallbackPort: fallbackPort ?? (port === undefined ? await freePort() : undefined),
    },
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
  const busy = createServer((_req, res) => {
    res.writeHead(404);
    res.end("no");
  });
  const r = await printChat(port, () => {
    // the port is taken between the probe and the listen
    busy.listen(port, "127.0.0.1");
    return personalApp(tmpDir(), new FakeBrain()).app;
  });
  busy.close();
  assert.equal(r.code, 1);
  assert.match(r.err, /cannot listen on port/);
});

// ---- one app per home ----------------------------------------------------------------------

test("test_chat_without_a_port_goes_where_the_homes_record_says_on_any_port_and_builds_nothing", async () => {
  const { app } = personalApp(tmpDir(), reply("from the server on its own port"));
  const server = await startServer(app);
  try {
    const port = Number(new URL(server.url).port);
    writeRecord({ pid: process.pid, port, kind: "server" });
    const r = await printChat(undefined, () => assert.fail("it builds nothing"));
    assert.equal(r.code, 0);
    assert.match(r.out, /from the server on its own port/);
    assert.deepEqual(readRecord(), { pid: process.pid, port, kind: "server" }); // not its record: left alone
  } finally {
    dropRecord(process.pid);
    await server.close();
  }
});

test("test_a_record_nothing_answers_for_is_replaced_by_the_chat_that_builds_its_own_app_and_gone_after", async () => {
  const stale = await freePort();
  writeRecord({ pid: 2_000_000, port: stale, kind: "server" });
  const own = await freePort();
  const r = await printChat(
    undefined,
    () => personalApp(tmpDir(), reply("from its own app")).app,
    {},
    own,
  );
  assert.equal(r.code, 0);
  assert.match(r.out, /from its own app/);
  assert.match(r.err, new RegExp(`nothing answered on port ${own}`));
  assert.equal(readRecord(), null); // gone with the app
});

test("test_a_record_a_hard_kill_left_on_this_port_does_not_block_the_start_though_its_pid_lives_on", async () => {
  const own = await freePort();
  // the killed server's pid now belongs to another live process (here: this test's parent)
  writeRecord({ pid: process.ppid, port: own, kind: "server" });
  const r = await printChat(
    undefined,
    () => personalApp(tmpDir(), reply("from its own app")).app,
    {},
    own,
  );
  assert.equal(r.code, 0);
  assert.match(r.out, /from its own app/);
  assert.equal(readRecord(), null); // it took the record over, and dropped it on the way out
});

test("test_a_chat_records_itself_while_it_runs_a_second_chat_goes_to_it_and_the_record_is_gone_after_quit", async () => {
  const own = await freePort();
  const out = new Term(60, 12);
  const kb = new Keyboard();
  let built = 0;
  const first = chat(
    { resume: false },
    {
      input: kb,
      output: out,
      err: new PassThrough(),
      env: { TERM: "xterm" },
      cwd: tmpDir(),
      fallbackPort: own,
      build: () => {
        built++;
        return personalApp(tmpDir(), reply("said to the second chat")).app;
      },
    },
  );
  for (let i = 0; i < 500 && !out.lines().join("\n").includes("/quit leaves"); i++) await sleep(10);
  assert.deepEqual(readRecord(), { pid: process.pid, port: own, kind: "chat" });
  const second = await printChat(undefined, () => assert.fail("it builds nothing"));
  assert.equal(second.code, 0);
  assert.match(second.out, /said to the second chat/);
  assert.equal(built, 1);
  await kb.type("/quit\r");
  assert.equal(await first, 0);
  assert.equal(readRecord(), null);
});

test("test_a_chat_that_loses_the_race_for_the_port_connects_to_the_one_that_won", async () => {
  const port = await freePort();
  const winner = createServer(personalApp(tmpDir(), reply("from the winner")).app.handler);
  try {
    const r = await printChat(
      undefined,
      () => {
        // the other chat listens, and records itself, between this one's look and its listen
        winner.listen(port, "127.0.0.1");
        writeRecord({ pid: process.ppid, port, kind: "chat" });
        return personalApp(tmpDir(), new FakeBrain()).app;
      },
      {},
      port,
    );
    assert.equal(r.code, 0);
    assert.match(r.out, /from the winner/);
  } finally {
    dropRecord(process.ppid);
    winner.closeAllConnections();
    winner.close();
  }
});

test("test_the_default_command_and_serve_refuse_to_start_beside_a_live_record_and_name_what_holds_it", async () => {
  const { app } = personalApp(tmpDir(), new FakeBrain());
  const server = await startServer(app);
  try {
    const port = Number(new URL(server.url).port);
    writeRecord({ pid: process.ppid, port, kind: "chat" });
    const said = new RegExp(
      `already served by a terminal chat \\(pid ${process.ppid}\\) on port ${port}`,
    );
    const plain = await run("--port", "0");
    assert.equal(plain.code, 1);
    assert.match(plain.err, said);
    await run("user", "add", "alice", "--admin");
    const serving = await run("serve", "--port", "0");
    assert.equal(serving.code, 1);
    assert.match(serving.err, said);
  } finally {
    dropRecord(process.ppid);
    await server.close();
  }
});

test("test_the_light_app_of_a_chat_works_in_its_folder_makes_no_workspaces_folder_and_picks_up_nothing", async () => {
  const cwd = tmpDir();
  const elsewhere = path.join(tmpDir(), "known");
  mkdirSync(elsewhere);
  mkdirSync(projectDir(elsewhere), { recursive: true });
  writeFileSync(path.join(projectDir(elsewhere), "repo.txt"), elsewhere); // a project the home knows
  const before = process.cwd();
  process.chdir(tmpDir());
  try {
    const light = chatApp(cwd);
    await light.app.start();
    assert.deepEqual(
      light.projects.all().map((p) => p.repo),
      [resolveReal(cwd)], // its folder, and not the known one
    );
    assert.ok(!existsSync(path.join(process.cwd(), "workspaces")));
    assert.ok(!existsSync(path.join(cwd, "workspaces")));
    await light.app.stop();
    // the same home with the default app does pick the known project up
    const full = personalApp(tmpDir(), new FakeBrain());
    await full.app.start();
    assert.equal(full.projects.all().length, 3); // its own, the known one, and the chat's folder
    await full.app.stop();
  } finally {
    process.chdir(before);
  }
});

// ---- fix round 2: the record is never taken from a live holder ------------------------------

test("test_chat_with_a_port_beside_a_live_record_on_another_port_builds_nothing_and_leaves_the_record", async () => {
  const { app } = personalApp(tmpDir(), reply("from the server"));
  const server = await startServer(app);
  try {
    const port = Number(new URL(server.url).port);
    const record = { pid: process.ppid, port, kind: "server" } as const;
    writeRecord(record);
    const r = await printChat(await freePort(), () => assert.fail("it builds nothing"));
    assert.equal(r.code, 1);
    assert.match(r.err, new RegExp(`this home is served on port ${port}: drop --port`));
    assert.deepEqual(readRecord(), record);
  } finally {
    dropRecord(process.ppid);
    await server.close();
  }
});

test("test_a_chat_that_starts_as_a_server_claims_the_home_ends_with_one_app_and_the_servers_record", async () => {
  const { app } = personalApp(tmpDir(), reply("from the server"));
  const server = await startServer(app);
  const own = await freePort();
  try {
    const port = Number(new URL(server.url).port);
    const record = { pid: process.ppid, port, kind: "server" } as const;
    let built = 0;
    const r = await printChat(
      undefined,
      () => {
        built++;
        writeRecord(record); // the server claims the home after the chat looked, before it listens
        return personalApp(tmpDir(), reply("from the chat's own app")).app;
      },
      {},
      own,
    );
    assert.equal(r.code, 0);
    assert.match(r.out, /from the server/); // it went to the holder
    assert.equal(built, 1);
    assert.deepEqual(readRecord(), record); // and did not take or remove the record
    await assert.rejects(fetch(`http://127.0.0.1:${own}/api/status`)); // its own app is gone
  } finally {
    dropRecord(process.ppid);
    await server.close();
  }
});

test("test_a_process_drops_only_its_own_record", () => {
  writeRecord({ pid: process.ppid, port: 1, kind: "server" });
  dropRecord(process.pid);
  assert.equal(readRecord()?.pid, process.ppid);
  dropRecord(process.ppid);
  assert.equal(readRecord(), null);
});

test("test_a_record_of_a_dead_process_is_not_live_though_something_answers_on_its_port", async () => {
  const { app } = personalApp(tmpDir(), reply("from another home's server"));
  const server = await startServer(app);
  try {
    const port = Number(new URL(server.url).port);
    writeRecord({ pid: 2_000_000, port, kind: "server" }); // left by a hard kill
    const own = await freePort();
    let built = 0;
    const r = await printChat(
      undefined,
      () => {
        built++;
        return personalApp(tmpDir(), reply("from its own app")).app;
      },
      {},
      own,
    );
    assert.equal(r.code, 0);
    assert.equal(built, 1);
    assert.match(r.out, /from its own app/);
    assert.equal(readRecord(), null);
  } finally {
    await server.close();
  }
});

// ---- final review: what a chat's exit leaves, the order of a start, the claim --------------

/** A developer that waits as a model run does: until it is aborted or released. What it writes after that is the harm. */
class Blocking extends FakeBrain {
  readonly began = Promise.withResolvers<AbortSignal | undefined>();
  readonly release = Promise.withResolvers<void>();
  private readonly late: string;

  constructor(late: string) {
    super();
    this.late = late;
  }

  override async run(
    request: BrainRequest,
    _trace?: Trace,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!request.claude_code) {
      return newBrainResult({ session_id: "s-r", text: "", structured: ROUTE });
    }
    this.requests.push(request);
    this.began.resolve(signal);
    await abortable(this.release.promise, signal);
    writeFileSync(this.late, "written after the chat left");
    return newBrainResult({ session_id: "s-dev", text: "done" });
  }
}

test("test_a_chat_that_built_its_app_stops_the_run_its_message_started_when_it_leaves", async () => {
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const late = path.join(dir, "late.txt");
  const brain = new Blocking(late);
  const { app, project } = personalApp(dir, brain, { repo });
  const own = await freePort();
  const out = new Term(60, 12);
  const kb = new Keyboard();
  const done = chat(
    { resume: false },
    {
      input: kb,
      output: out,
      err: new PassThrough(),
      env: { TERM: "xterm" },
      cwd: repo,
      fallbackPort: own,
      build: () => app,
    },
  );
  for (let i = 0; i < 500 && !out.lines().join("\n").includes("/quit leaves"); i++) await sleep(10);
  await kb.type("go\r");
  const signal = await brain.began.promise;
  await kb.type("/quit\r");
  assert.equal(await done, 0);
  assert.equal(signal?.aborted, true, "the run is aborted when the chat that ran the app leaves");
  const id = project.log.chats([]).find((c) => c.source === "tui")?.id ?? "";
  assert.ok(id);
  assert.equal(project.lobby.running(id), false);
  brain.release.resolve(); // a run that was left going would write now
  await sleep(50);
  assert.equal(existsSync(late), false);
});

test("test_stopping_an_app_aborts_the_features_runs_of_every_project_and_leaves_them_cut_off_for_the_next_start", async () => {
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const brain = new Blocking(path.join(dir, "late.txt"));
  const one = personalApp(dir, brain, { repo });
  await one.project.orch.startFeature("build it", { chat: "web:1" });
  const signal = await brain.began.promise;
  await one.app.stop();
  assert.equal(signal?.aborted, true);
  // the abort logged nothing: the next app picks the run up again
  const next = new Blocking(path.join(dir, "late.txt"));
  const two = personalApp(dir, next, { repo });
  await two.app.start();
  assert.ok(
    await Promise.race([next.began.promise.then(() => true), sleep(3000).then(() => false)]),
  );
  await two.app.stop();
});

test("test_a_starter_that_loses_the_claim_has_picked_up_no_cut_off_work", async () => {
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const first = new Blocking(path.join(dir, "late.txt"));
  const one = personalApp(dir, first, { repo });
  await one.project.orch.startFeature("build it", { chat: "web:1" });
  await first.began.promise;
  await one.app.stop(); // the run is cut off
  const winner = await startServer(personalApp(tmpDir(), reply("from the winner")).app);
  try {
    const loser = new Blocking(path.join(dir, "late.txt"));
    const record = {
      pid: process.ppid,
      port: Number(new URL(winner.url).port),
      kind: "server",
    } as const;
    const r = await printChat(
      undefined,
      () => {
        writeRecord(record); // the winner claims the home after the chat looked, before it listens
        return personalApp(dir, loser, { repo }).app;
      },
      {},
      await freePort(),
    );
    assert.equal(r.code, 0);
    assert.match(r.out, /from the winner/);
    assert.equal(loser.requests.length, 0, "a starter that lost picked up nothing");
  } finally {
    dropRecord(process.ppid);
    await winner.close();
  }
});

test("test_a_record_that_other_starters_keep_changing_is_never_written_over_after_three_tries", async () => {
  const port = await freePort();
  let n = 0;
  // what answers on the record's port is no luxebots, and each look at it finds the record changed
  const other = createServer((_req, res) => {
    writeRecord({ pid: process.ppid, port, kind: n++ % 2 === 0 ? "chat" : "server" });
    res.writeHead(500);
    res.end("no");
  });
  await once(other.listen(port, "127.0.0.1"), "listening");
  try {
    writeRecord({ pid: process.ppid, port, kind: "server" });
    // a claim error, which the default command answers with one line and exit 1, not a stack trace
    await assert.rejects(claimHome({ pid: process.pid, port: 1, kind: "chat" }), (e) => {
      assert.ok(e instanceof ClaimError);
      assert.match(e.message, /server\.json/);
      return true;
    });
    assert.equal(readRecord()?.pid, process.ppid); // theirs, not ours
    assert.ok(n >= 3);
  } finally {
    other.closeAllConnections();
    other.close();
    dropRecord(process.ppid);
  }
});

test("test_shutdown_closes_the_server_and_returns_within_its_bound_when_stop_never_settles", async () => {
  const server = createServer((_req, res) => res.write("open stream"));
  await once(server.listen(0, "127.0.0.1"), "listening");
  const started = performance.now();
  await shutdown(server, () => new Promise<void>(() => {}), 100);
  assert.ok(performance.now() - started < 2000);
  assert.equal(server.listening, false);
});

test("test_shutdown_waits_for_a_stop_that_ends_in_time_and_survives_one_that_fails", async () => {
  const server = createServer();
  await once(server.listen(0, "127.0.0.1"), "listening");
  let stopped = false;
  await shutdown(server, async () => {
    stopped = true;
  });
  assert.ok(stopped);
  const again = createServer();
  await once(again.listen(0, "127.0.0.1"), "listening");
  await shutdown(again, () => Promise.reject(new Error("boom")));
});

/** `luxebots secret` over a store in a fresh folder, its stdin one piece of `typed`, what it wrote kept. */
function secretCli(typed = "") {
  const secrets = Secrets.in(tmpDir());
  const out = new PassThrough().setEncoding("utf-8");
  const err = new PassThrough().setEncoding("utf-8");
  const input = new PassThrough();
  input.end(typed);
  const said = (stream: PassThrough): string => {
    stream.end();
    return stream.read() ?? "";
  };
  return {
    secrets,
    run: (action: string | undefined, name?: string, noCheck = false) =>
      runSecret(action, name, noCheck, { secrets, input, out, err }),
    out: () => said(out),
    err: () => said(err),
  };
}

test("test_secret_set_reads_the_value_from_stdin_keeps_it_and_never_prints_it", async () => {
  const cli = secretCli("discord-token-VALUE\n");
  assert.equal(await cli.run("set", "discord.token"), 0);
  assert.equal(cli.secrets.get("discord.token"), "discord-token-VALUE");
  assert.equal(cli.out(), "discord.token set\n");
  assert.ok(!cli.err().includes("VALUE"));
});

test("test_secret_set_runs_the_check_of_a_known_name_unless_told_not_to", async () => {
  const refused = secretCli("not-a-key\n");
  assert.equal(await refused.run("set", "anthropic.api_key"), 1);
  assert.match(refused.err(), /not an Anthropic API key/);
  assert.ok(!refused.err().includes("not-a-key\n\n")); // the value is not echoed
  assert.equal(refused.secrets.get("anthropic.api_key"), null);

  const skipped = secretCli("sk-ant-offline\n");
  assert.equal(await skipped.run("set", "anthropic.api_key", true), 0);
  assert.equal(skipped.secrets.get("anthropic.api_key"), "sk-ant-offline");
  assert.equal(
    skipped.secrets.list().find((r) => r.name === "anthropic.api_key")?.verified_at,
    null,
  );
});

test("test_secret_set_refuses_an_unknown_name_with_the_known_ones_and_reads_no_stdin", async () => {
  const cli = secretCli("VALUE");
  await assert.rejects(
    cli.run("set", "made.up"),
    /unknown secret made\.up; known: anthropic\.api_key/,
  );
  assert.equal(cli.secrets.get("made.up"), null);
  await assert.rejects(cli.run("set"), /secret set needs a name/);
  await assert.rejects(cli.run("frobnicate"), /invalid choice: 'frobnicate'/);
});

test("test_secret_list_names_every_secret_and_its_state_and_never_a_value", async () => {
  const cli = secretCli();
  cli.secrets.set("telegram.token", "tg-VALUE", { verified: true });
  cli.secrets.markUnreadable("gitlab.token");
  assert.equal(await cli.run("list"), 0);
  const out = cli.out();
  assert.ok(!out.includes("VALUE"));
  assert.match(out, /^telegram\.token +Telegram bot token: set, updated \S+, verified \S+$/m);
  assert.match(out, /^google\.api_key +Google API key \(Gemini\): not set$/m);
  assert.match(out, /^gitlab\.token +GitLab token: needs to be set again$/m);
});

test("test_secret_drop_forgets_a_secret_and_says_when_there_was_none", async () => {
  const cli = secretCli();
  cli.secrets.set("telegram.token", "tg");
  assert.equal(await cli.run("drop", "telegram.token"), 0);
  assert.equal(await cli.run("drop", "telegram.token"), 0);
  assert.equal(cli.out(), "telegram.token dropped\ntelegram.token was not set\n");
  assert.equal(cli.secrets.get("telegram.token"), null);
});

test("test_every_start_moves_what_an_older_version_kept_into_the_store_first", async () => {
  const root = home();
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "anthropic_api_key"), "sk-ant-OLDKEY\n");
  const listed = await run("secret", "list");
  assert.equal(listed.code, 0);
  assert.ok(!existsSync(path.join(root, "anthropic_api_key")));
  assert.equal(Secrets.in(root).get("anthropic.api_key"), "sk-ant-OLDKEY");
  assert.ok(existsSync(path.join(root, "pre-secrets")));
  const unknown = await run("secret", "set", "made.up");
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /unknown secret made\.up/);
});
