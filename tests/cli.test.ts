import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { PassThrough } from "node:stream";
import { mock, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { FakeBrain } from "../src/brains/brain.ts";
import { chat, chatApp, editorToolsOf, main, runSecret, shutdown } from "../src/cli.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  type TraceListener,
} from "../src/core/domain.ts";
import { homeDir, projectDir } from "../src/core/home.ts";
import { openSecretKey, Secrets } from "../src/core/secrets.ts";
import { Users } from "../src/core/users.ts";
import type { App } from "../src/server/server.ts";
import {
  ClaimError,
  claimHome,
  dropRecord,
  readRecord,
  writeRecord,
} from "../src/server/server_record.ts";
import { untilAborted } from "../src/std/aio.ts";
import { resolveReal } from "../src/std/files.ts";
import { accountKeyKeeper } from "../src/std/seal.ts";
import {
  companyApp,
  eventually,
  freshHome,
  OWNER_KEY,
  personalApp,
  startServer,
  temporaryFolder,
  withEnv,
} from "./support/helpers.ts";
import { LOW_EFFORT_ROUTE } from "./support/scripts.ts";
import { Keyboard, VirtualTerminal } from "./support/tui_term.ts";

interface CommandOutcome {
  code: number;
  stdout: string;
  stderr: string;
}

async function run(...argv: string[]): Promise<CommandOutcome> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const log = mock.method(console, "log", (...values: unknown[]): void => {
    stdout.push(values.join(" "));
  });
  const error = mock.method(console, "error", (...values: unknown[]): void => {
    stderr.push(values.join(" "));
  });
  try {
    const code = await main(argv);
    return { code, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
  } finally {
    log.mock.restore();
    error.mock.restore();
  }
}

async function unusedPort(): Promise<number> {
  const probe = createServer();
  await once(probe.listen(0, "127.0.0.1"), "listening");
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

interface PrintChat {
  port?: number;
  build: () => App;
  fallbackPort?: number;
}

interface PrintedChat {
  code: number;
  stdout: string;
  stderr: string;
}

async function printChat({ port, build, fallbackPort }: PrintChat): Promise<PrintedChat> {
  const seen = { stdout: "", stderr: "" };
  const output = new PassThrough().on("data", (chunk: Buffer): void => {
    seen.stdout += chunk;
  });
  const errorOutput = new PassThrough().on("data", (chunk: Buffer): void => {
    seen.stderr += chunk;
  });
  const code = await chat(
    { port, resume: false, print: "hello" },
    {
      input: new PassThrough(),
      output,
      errorOutput: errorOutput,
      env: {},
      cwd: temporaryFolder(),
      build,
      accessKey: (): string => OWNER_KEY,
      fallbackPort: fallbackPort ?? (port === undefined ? await unusedPort() : undefined),
    },
  );
  return { code, ...seen };
}

const reply = (text: string): FakeBrain =>
  new FakeBrain(
    newBrainResult({ sessionId: "s-r", text: "", structured: LOW_EFFORT_ROUTE }),
    newBrainResult({ sessionId: "s-dev", text }),
  );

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
    _trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!request.claudeCode) {
      return newBrainResult({ sessionId: "s-r", text: "", structured: LOW_EFFORT_ROUTE });
    }
    this.requests.push(request);
    this.began.resolve(signal);
    await untilAborted(this.release.promise, signal);
    writeFileSync(this.late, "written after the chat left");
    return newBrainResult({ sessionId: "s-dev", text: "done" });
  }
}

const WELCOME_TIMEOUT_MS = 15_000;
const ABORTED_RUN_SETTLE_MS = 50;
const PICK_UP_TIMEOUT_MS = 3000;
const NO_SUCH_PID = 2_000_000;

interface SecretCli {
  secrets: Secrets;
  run(action: string | undefined, name?: string, options?: { noCheck: boolean }): Promise<number>;
  stdout(): string;
  stderr(): string;
}

function secretCli(typed = ""): SecretCli {
  const secrets = Secrets.inHome(temporaryFolder());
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
    run: (
      action: string | undefined,
      name?: string,
      options: { noCheck: boolean } = { noCheck: false },
    ): Promise<number> =>
      runSecret(action, name, options.noCheck, { secrets, input, output: out, errorOutput: err }),
    stdout: () => said(out),
    stderr: () => said(err),
  };
}

async function checkUsersAreManaged(): Promise<void> {
  const added = await run("user", "add", "alice", "--admin");
  assert.equal(added.code, 0);
  assert.match(added.stdout, /^alice: hc_\S+\nShown once\./);
  const key = /alice: (hc_\S+)/.exec(added.stdout)?.[1] ?? "";
  assert.ok(new Users(path.join(homeDir(), "users.json")).userOfKey(key)?.admin);

  await run("user", "add", "bob");
  assert.equal((await run("user", "list")).stdout, "alice (admin)\nbob");
  assert.equal((await run("user", "remove", "bob")).stdout, "removed");
  assert.equal((await run("user", "remove", "bob")).stdout, "no user bob");
  assert.equal((await run("user", "list")).stdout, "alice (admin)");
}

async function checkWrongArgumentsPrintTheUsage(): Promise<void> {
  freshHome();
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
      /argument --effort: invalid choice: 'turbo' \(choose from 'low', 'medium', 'high', 'xhigh', 'max', 'auto'\)/,
    ],
  ];
  for (const [argv, message] of cases) {
    const outcome = await run(...argv);
    assert.equal(outcome.code, 2, argv.join(" "));
    assert.match(outcome.stderr, /^usage: luxebots/, argv.join(" "));
    assert.match(outcome.stderr, message, argv.join(" "));
    assert.equal(outcome.stdout, "", argv.join(" "));
  }
}

async function checkHelpPrintsTheUsage(): Promise<void> {
  freshHome();
  const outcome = await run("--help");
  assert.equal(outcome.code, 0);
  assert.match(outcome.stdout, /^usage: luxebots/);
  assert.match(
    outcome.stdout,
    /\n {7}luxebots chat \[--port PORT\] \[--continue\] \[--model MODEL\] \[--effort EFFORT\] \[-p TEXT\]/,
  );
}

async function checkTheEditorToolsModeIsRead(): Promise<void> {
  freshHome();
  await run("user", "add", "alice", "--admin");
  for (const bad of ["warp", "MCP"]) {
    const outcome = await withEnv({ LUXEBOTS_EDITOR_TOOLS: bad }, () =>
      run("serve", "--port", "0"),
    );
    assert.equal(outcome.code, 2, JSON.stringify(bad));
    assert.match(outcome.stderr, /^usage: luxebots/);
    assert.match(
      outcome.stderr,
      new RegExp(
        `LUXEBOTS_EDITOR_TOOLS: invalid choice: '${bad}' \\(choose from 'mcp', 'wrap', 'native'\\)`,
      ),
    );
    assert.equal(outcome.stdout, "");
  }
  freshHome();
  assert.equal(editorToolsOf(""), undefined);
  assert.equal(editorToolsOf("wrap"), "wrap");
}

test("test_the_cli_manages_users_prints_the_usage_for_wrong_arguments_and_help_and_reads_the_editor_tools_mode", async (): Promise<void> => {
  await checkUsersAreManaged();
  await checkWrongArgumentsPrintTheUsage();
  await checkHelpPrintsTheUsage();
  await checkTheEditorToolsModeIsRead();
});

async function checkChatBuildsItsAppWhenNothingAnswers(): Promise<void> {
  const port = await unusedPort();
  let built = 0;
  const outcome = await printChat({
    port,
    build: () => {
      built++;
      return personalApp(temporaryFolder(), reply("from the app built here")).app;
    },
  });
  assert.equal(outcome.code, 0);
  assert.equal(built, 1);
  assert.match(outcome.stdout, /from the app built here/);
  assert.match(outcome.stderr, new RegExp(`nothing answered on port ${port}: the app runs here`));
  await assert.rejects(fetch(`http://127.0.0.1:${port}/api/status`), "the app stopped");
}

async function checkChatUsesTheServerThatAnswers(): Promise<void> {
  freshHome();
  const { app } = personalApp(temporaryFolder(), reply("from the server that runs"));
  const server = await startServer(app);
  try {
    let built = 0;
    const outcome = await printChat({
      port: Number(new URL(server.url).port),
      build: () => {
        built++;
        return personalApp(temporaryFolder(), new FakeBrain()).app;
      },
    });
    assert.equal(outcome.code, 0);
    assert.equal(built, 0);
    assert.match(outcome.stdout, /from the server that runs/);
    assert.equal(outcome.stderr, "");
    assert.equal((await fetch(`${server.url}/api/status`)).status, 200, "still running");
  } finally {
    await server.close();
  }
}

async function checkChatRefusesACompanyServer(): Promise<void> {
  freshHome();
  const users = new Users(path.join(temporaryFolder(), "users.json"));
  users.add("alice");
  const server = await startServer(companyApp(users).app);
  try {
    const outcome = await printChat({
      port: Number(new URL(server.url).port),
      build: () => assert.fail("it builds nothing"),
    });
    assert.equal(outcome.code, 1);
    assert.match(
      outcome.stderr,
      /is not this home's luxebots \(it does not hold this home's key\)/,
    );
    assert.equal(outcome.stdout, "");
  } finally {
    await server.close();
  }
}

async function checkChatRefusesWhatIsNotALuxebotsServer(): Promise<void> {
  freshHome();
  const other = createServer((_request, response) => {
    response.writeHead(404);
    response.end("no");
  });
  await once(other.listen(0, "127.0.0.1"), "listening");
  try {
    const { port } = other.address() as AddressInfo;
    const outcome = await printChat({ port, build: () => assert.fail("it builds nothing") });
    assert.equal(outcome.code, 1);
    assert.match(
      outcome.stderr,
      /is not this home's luxebots \(it does not hold this home's key\)/,
    );
  } finally {
    other.close();
  }
}

async function checkChatReportsAPortTakenBeforeItListens(): Promise<void> {
  freshHome();
  const port = await unusedPort();
  const busy = createServer((_request, response) => {
    response.writeHead(404);
    response.end("no");
  });
  const outcome = await printChat({
    port,
    build: () => {
      busy.listen(port, "127.0.0.1");
      return personalApp(temporaryFolder(), new FakeBrain()).app;
    },
  });
  busy.close();
  assert.equal(outcome.code, 1);
  assert.match(outcome.stderr, /cannot listen on port/);
}

test("test_chat_builds_its_app_here_uses_the_server_that_answers_and_refuses_what_is_not_a_luxebots_server", async (): Promise<void> => {
  await checkChatBuildsItsAppWhenNothingAnswers();
  await checkChatUsesTheServerThatAnswers();
  await checkChatRefusesACompanyServer();
  await checkChatRefusesWhatIsNotALuxebotsServer();
  await checkChatReportsAPortTakenBeforeItListens();
});

async function checkChatFollowsTheRecordedPort(): Promise<void> {
  const { app } = personalApp(temporaryFolder(), reply("from the server on its own port"));
  const server = await startServer(app);
  try {
    const port = Number(new URL(server.url).port);
    writeRecord({ pid: process.pid, port, kind: "server" });
    const outcome = await printChat({ build: () => assert.fail("it builds nothing") });
    assert.equal(outcome.code, 0);
    assert.match(outcome.stdout, /from the server on its own port/);
    assert.deepEqual(readRecord(), { pid: process.pid, port, kind: "server" }, "left alone");
  } finally {
    dropRecord(process.pid);
    await server.close();
  }
}

async function checkChatReplacesAStaleRecord(): Promise<void> {
  freshHome();
  const stale = await unusedPort();
  writeRecord({ pid: NO_SUCH_PID, port: stale, kind: "server" });
  const own = await unusedPort();
  const outcome = await printChat({
    build: () => personalApp(temporaryFolder(), reply("from its own app")).app,
    fallbackPort: own,
  });
  assert.equal(outcome.code, 0);
  assert.match(outcome.stdout, /from its own app/);
  assert.match(outcome.stderr, new RegExp(`nothing answered on port ${own}`));
  assert.equal(readRecord(), null, "the record goes with the app");
}

async function checkChatReplacesARecordWhosePidWasReused(): Promise<void> {
  freshHome();
  const own = await unusedPort();
  writeRecord({ pid: process.ppid, port: own, kind: "server" });
  const outcome = await printChat({
    build: () => personalApp(temporaryFolder(), reply("from its own app")).app,
    fallbackPort: own,
  });
  assert.equal(outcome.code, 0);
  assert.match(outcome.stdout, /from its own app/);
  assert.equal(readRecord(), null, "the record goes with the app");
}

async function checkChatGoesToTheChatThatListenedFirst(): Promise<void> {
  freshHome();
  const port = await unusedPort();
  const winner = createServer(personalApp(temporaryFolder(), reply("from the winner")).app.handler);
  try {
    const outcome = await printChat({
      build: () => {
        winner.listen(port, "127.0.0.1");
        writeRecord({ pid: process.ppid, port, kind: "chat" });
        return personalApp(temporaryFolder(), new FakeBrain()).app;
      },
      fallbackPort: port,
    });
    assert.equal(outcome.code, 0);
    assert.match(outcome.stdout, /from the winner/);
  } finally {
    dropRecord(process.ppid);
    winner.closeAllConnections();
    winner.close();
  }
}

async function checkServerCommandsRefuseALiveHolder(): Promise<void> {
  freshHome();
  const { app } = personalApp(temporaryFolder(), new FakeBrain());
  const server = await startServer(app);
  try {
    const port = Number(new URL(server.url).port);
    writeRecord({ pid: process.ppid, port, kind: "chat" });
    const said = new RegExp(
      `already served by a terminal chat \\(pid ${process.ppid}\\) on port ${port}`,
    );
    const plain = await run("--port", "0");
    assert.equal(plain.code, 1);
    assert.match(plain.stderr, said);
    await run("user", "add", "alice", "--admin");
    const serving = await run("serve", "--port", "0");
    assert.equal(serving.code, 1);
    assert.match(serving.stderr, said);
  } finally {
    dropRecord(process.ppid);
    await server.close();
  }
}

async function checkChatRefusesAnotherPortThanTheRecorded(): Promise<void> {
  freshHome();
  const { app } = personalApp(temporaryFolder(), reply("from the server"));
  const server = await startServer(app);
  try {
    const port = Number(new URL(server.url).port);
    const record = { pid: process.ppid, port, kind: "server" } as const;
    writeRecord(record);
    const outcome = await printChat({
      port: await unusedPort(),
      build: () => assert.fail("it builds nothing"),
    });
    assert.equal(outcome.code, 1);
    assert.match(outcome.stderr, new RegExp(`this home is served on port ${port}: drop --port`));
    assert.deepEqual(readRecord(), record);
  } finally {
    dropRecord(process.ppid);
    await server.close();
  }
}

function checkOnlyTheHolderDropsTheRecord(): void {
  freshHome();
  writeRecord({ pid: process.ppid, port: 1, kind: "server" });
  dropRecord(process.pid);
  assert.equal(readRecord()?.pid, process.ppid);
  dropRecord(process.ppid);
  assert.equal(readRecord(), null, "the record goes with the app");
}

async function checkChatIgnoresAnotherHomesServer(): Promise<void> {
  freshHome();
  const { app } = personalApp(temporaryFolder(), reply("from another home's server"));
  const server = await startServer(app);
  try {
    const port = Number(new URL(server.url).port);
    writeRecord({ pid: NO_SUCH_PID, port, kind: "server" });
    const own = await unusedPort();
    let built = 0;
    const outcome = await printChat({
      build: () => {
        built++;
        return personalApp(temporaryFolder(), reply("from its own app")).app;
      },
      fallbackPort: own,
    });
    assert.equal(outcome.code, 0);
    assert.equal(built, 1);
    assert.match(outcome.stdout, /from its own app/);
    assert.equal(readRecord(), null, "the record goes with the app");
  } finally {
    await server.close();
  }
}

test("test_a_chat_follows_the_homes_record_never_takes_it_from_a_live_holder_and_replaces_a_stale_one", async (): Promise<void> => {
  await checkChatFollowsTheRecordedPort();
  await checkChatReplacesAStaleRecord();
  await checkChatReplacesARecordWhosePidWasReused();
  await checkChatGoesToTheChatThatListenedFirst();
  await checkServerCommandsRefuseALiveHolder();
  await checkChatRefusesAnotherPortThanTheRecorded();
  checkOnlyTheHolderDropsTheRecord();
  await checkChatIgnoresAnotherHomesServer();
});

async function checkAChatRecordsItselfWhileItRuns(): Promise<void> {
  const own = await unusedPort();
  const out = new VirtualTerminal(60, 12);
  const keyboard = new Keyboard();
  let built = 0;
  const first = chat(
    { resume: false },
    {
      input: keyboard,
      output: out,
      errorOutput: new PassThrough(),
      env: { TERM: "xterm" },
      cwd: temporaryFolder(),
      fallbackPort: own,
      accessKey: (): string => OWNER_KEY,
      build: () => {
        built++;
        return personalApp(temporaryFolder(), reply("said to the second chat")).app;
      },
    },
  );
  await eventually(
    "the welcome",
    () => out.lines().join("\n").includes("/quit leaves"),
    WELCOME_TIMEOUT_MS,
  );
  assert.deepEqual(readRecord(), { pid: process.pid, port: own, kind: "chat" });
  const second = await printChat({ build: () => assert.fail("it builds nothing") });
  assert.equal(second.code, 0);
  assert.match(second.stdout, /said to the second chat/);
  assert.equal(built, 1);
  await keyboard.type("/quit\r");
  assert.equal(await first, 0);
  assert.equal(readRecord(), null, "the record goes with the app");
}

async function checkLeavingAChatAbortsTheRunItStarted(): Promise<void> {
  freshHome();
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const late = path.join(dir, "late.txt");
  const brain = new Blocking(late);
  const { app, project } = personalApp(dir, brain, { repo });
  const own = await unusedPort();
  const out = new VirtualTerminal(60, 12);
  const keyboard = new Keyboard();
  const done = chat(
    { resume: false },
    {
      input: keyboard,
      output: out,
      errorOutput: new PassThrough(),
      env: { TERM: "xterm" },
      cwd: repo,
      fallbackPort: own,
      accessKey: (): string => OWNER_KEY,
      build: () => app,
    },
  );
  await eventually(
    "the welcome",
    () => out.lines().join("\n").includes("/quit leaves"),
    WELCOME_TIMEOUT_MS,
  );
  await keyboard.type("go\r");
  const signal = await brain.began.promise;
  await keyboard.type("/quit\r");
  assert.equal(await done, 0);
  assert.equal(signal?.aborted, true, "the run is aborted when the chat that ran the app leaves");
  const id = project.log.chats([]).find((c) => c.source === "tui")?.id ?? "";
  assert.ok(id);
  assert.equal(project.lobby.running(id), false);
  brain.release.resolve();
  await sleep(ABORTED_RUN_SETTLE_MS);
  assert.equal(existsSync(late), false, "no run was left going to write after the chat left");
}

test("test_a_terminal_chat_records_itself_and_stops_the_run_its_message_started_when_it_leaves", async (): Promise<void> => {
  await checkAChatRecordsItselfWhileItRuns();
  await checkLeavingAChatAbortsTheRunItStarted();
});

async function checkTheLightAppOfAChatTakesItsFolderOnly(): Promise<void> {
  const cwd = temporaryFolder();
  const elsewhere = path.join(temporaryFolder(), "known");
  mkdirSync(elsewhere);
  mkdirSync(projectDir(elsewhere), { recursive: true });
  writeFileSync(path.join(projectDir(elsewhere), "repo.txt"), elsewhere);
  const before = process.cwd();
  process.chdir(temporaryFolder());
  try {
    const light = chatApp(cwd);
    await light.app.start();
    assert.deepEqual(
      light.projects.builtProjects().map((p) => p.repo),
      [resolveReal(cwd)],
    );
    assert.ok(!existsSync(path.join(process.cwd(), "workspaces")));
    assert.ok(!existsSync(path.join(cwd, "workspaces")));
    await light.app.stop();
    const full = personalApp(temporaryFolder(), new FakeBrain());
    await full.app.start();
    assert.equal(full.projects.builtProjects().length, 3);
    await full.app.stop();
  } finally {
    process.chdir(before);
  }
}

async function checkAChatThatLostTheClaimUsesTheHolder(): Promise<void> {
  freshHome();
  const { app } = personalApp(temporaryFolder(), reply("from the server"));
  const server = await startServer(app);
  const own = await unusedPort();
  try {
    const port = Number(new URL(server.url).port);
    const record = { pid: process.ppid, port, kind: "server" } as const;
    let built = 0;
    const outcome = await printChat({
      build: () => {
        built++;
        writeRecord(record);
        return personalApp(temporaryFolder(), reply("from the chat's own app")).app;
      },
      fallbackPort: own,
    });
    assert.equal(outcome.code, 0);
    assert.match(outcome.stdout, /from the server/);
    assert.equal(built, 1);
    assert.deepEqual(readRecord(), record, "the holder's record is left alone");
    await assert.rejects(fetch(`http://127.0.0.1:${own}/api/status`), "its own app is gone");
  } finally {
    dropRecord(process.ppid);
    await server.close();
  }
}

async function checkAStoppedAppsRunIsPickedUpByTheNext(): Promise<void> {
  freshHome();
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const brain = new Blocking(path.join(dir, "late.txt"));
  const one = personalApp(dir, brain, { repo });
  await one.project.orch.startFeature("build it", { chat: "web:1" });
  const signal = await brain.began.promise;
  await one.app.stop();
  assert.equal(signal?.aborted, true, "the abort is not logged, so the next app runs it again");
  const next = new Blocking(path.join(dir, "late.txt"));
  const two = personalApp(dir, next, { repo });
  await two.app.start();
  assert.ok(
    await Promise.race([
      next.began.promise.then(() => true),
      sleep(PICK_UP_TIMEOUT_MS).then(() => false),
    ]),
  );
  await two.app.stop();
}

async function checkALosingStarterPicksUpNothing(): Promise<void> {
  freshHome();
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const first = new Blocking(path.join(dir, "late.txt"));
  const one = personalApp(dir, first, { repo });
  await one.project.orch.startFeature("build it", { chat: "web:1" });
  await first.began.promise;
  await one.app.stop();
  const winner = await startServer(personalApp(temporaryFolder(), reply("from the winner")).app);
  try {
    const loser = new Blocking(path.join(dir, "late.txt"));
    const record = {
      pid: process.ppid,
      port: Number(new URL(winner.url).port),
      kind: "server",
    } as const;
    const outcome = await printChat({
      build: () => {
        writeRecord(record);
        return personalApp(dir, loser, { repo }).app;
      },
      fallbackPort: await unusedPort(),
    });
    assert.equal(outcome.code, 0);
    assert.match(outcome.stdout, /from the winner/);
    assert.equal(loser.requests.length, 0, "a starter that lost picked up nothing");
  } finally {
    dropRecord(process.ppid);
    await winner.close();
  }
}

async function checkARecordThatKeepsChangingIsAClaimError(): Promise<void> {
  freshHome();
  const port = await unusedPort();
  let looks = 0;
  const other = createServer((_request, response) => {
    writeRecord({ pid: process.ppid, port, kind: looks++ % 2 === 0 ? "chat" : "server" });
    response.writeHead(500);
    response.end("no");
  });
  await once(other.listen(port, "127.0.0.1"), "listening");
  try {
    writeRecord({ pid: process.ppid, port, kind: "server" });
    await assert.rejects(
      claimHome({ pid: process.pid, port: 1, kind: "chat" }),
      (error: unknown) => {
        assert.ok(error instanceof ClaimError);
        assert.match(error.message, /server\.json/);
        return true;
      },
    );
    assert.equal(readRecord()?.pid, process.ppid, "the holder's record is not taken");
    assert.ok(looks >= 3);
  } finally {
    other.closeAllConnections();
    other.close();
    dropRecord(process.ppid);
  }
}

test("test_the_light_app_of_a_chat_a_claim_lost_to_a_server_and_the_cut_off_work_of_a_stopped_app", async (): Promise<void> => {
  await checkTheLightAppOfAChatTakesItsFolderOnly();
  await checkAChatThatLostTheClaimUsesTheHolder();
  await checkAStoppedAppsRunIsPickedUpByTheNext();
  await checkALosingStarterPicksUpNothing();
  await checkARecordThatKeepsChangingIsAClaimError();
});

async function checkShutdownClosesTheServerWithinItsBound(): Promise<void> {
  const server = createServer((_request, response) => response.write("open stream"));
  await once(server.listen(0, "127.0.0.1"), "listening");
  const started = performance.now();
  await shutdown(server, () => new Promise<void>(() => {}), 100);
  assert.ok(performance.now() - started < 2000);
  assert.equal(server.listening, false);
}

async function checkShutdownSurvivesAStopThatFails(): Promise<void> {
  freshHome();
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
}

test("test_shutdown_closes_the_server_within_its_bound_and_survives_a_stop_that_fails", async (): Promise<void> => {
  await checkShutdownClosesTheServerWithinItsBound();
  await checkShutdownSurvivesAStopThatFails();
});

async function checkSetKeepsAValueWithoutPrintingIt(): Promise<void> {
  const cli = secretCli("discord-token-VALUE\n");
  assert.equal(await cli.run("set", "discord.token"), 0);
  assert.equal(cli.secrets.get("discord.token"), "discord-token-VALUE");
  assert.equal(cli.stdout(), "discord.token set\n");
  assert.ok(!cli.stderr().includes("VALUE"));
}

async function checkSetChecksAKeyUnlessToldNotTo(): Promise<void> {
  freshHome();
  const refused = secretCli("not-a-key\n");
  assert.equal(await refused.run("set", "anthropic.api_key"), 1);
  assert.match(refused.stderr(), /not an Anthropic API key/);
  assert.ok(!refused.stderr().includes("not-a-key\n\n"), "the value is not echoed");
  assert.equal(refused.secrets.get("anthropic.api_key"), null);

  const skipped = secretCli("sk-ant-offline\n");
  assert.equal(await skipped.run("set", "anthropic.api_key", { noCheck: true }), 0);
  assert.equal(skipped.secrets.get("anthropic.api_key"), "sk-ant-offline");
  assert.equal(
    skipped.secrets.list().find((r) => r.name === "anthropic.api_key")?.verifiedAt,
    null,
  );
}

async function checkUnknownNamesAndActionsAreRefused(): Promise<void> {
  freshHome();
  const cli = secretCli("VALUE");
  await assert.rejects(
    cli.run("set", "made.up"),
    /unknown secret made\.up; known: anthropic\.api_key/,
  );
  assert.equal(cli.secrets.get("made.up"), null);
  await assert.rejects(cli.run("set"), /secret set needs a name/);
  await assert.rejects(cli.run("frobnicate"), /invalid choice: 'frobnicate'/);
}

async function checkListShowsStatesAndNoValue(): Promise<void> {
  freshHome();
  const cli = secretCli();
  cli.secrets.set("telegram.token", "tg-VALUE", { verified: true });
  cli.secrets.markUnreadable("gitlab.token");
  assert.equal(await cli.run("list"), 0);
  const out = cli.stdout();
  assert.ok(!out.includes("VALUE"));
  assert.match(out, /^telegram\.token +Telegram bot token: set, updated \S+, verified \S+$/m);
  assert.match(out, /^google\.api_key +Google API key \(Gemini\): not set$/m);
  assert.match(out, /^gitlab\.token +GitLab token: needs to be set again$/m);
}

async function checkDropSaysWhetherItWasSet(): Promise<void> {
  freshHome();
  const cli = secretCli();
  cli.secrets.set("telegram.token", "tg");
  assert.equal(await cli.run("drop", "telegram.token"), 0);
  assert.equal(await cli.run("drop", "telegram.token"), 0);
  assert.equal(cli.stdout(), "telegram.token dropped\ntelegram.token was not set\n");
  assert.equal(cli.secrets.get("telegram.token"), null);
}

async function checkTheNextStartMovesOldKeyFiles(): Promise<void> {
  freshHome();
  const root = homeDir();
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "anthropic_api_key"), "sk-ant-OLDKEY\n");
  const listed = await run("secret", "list");
  assert.equal(listed.code, 0);
  assert.ok(!existsSync(path.join(root, "anthropic_api_key")));
  const opened = Secrets.inHome(root, await openSecretKey(root, accountKeyKeeper()));
  assert.equal(opened.get("anthropic.api_key"), "sk-ant-OLDKEY");
  assert.ok(!readFileSync(opened.file, "utf-8").includes("sk-ant-OLDKEY"));
  const [copyFolder] = readdirSync(path.join(root, "pre-secrets"));
  assert.equal(
    readFileSync(path.join(root, "pre-secrets", copyFolder, "anthropic_api_key"), "utf-8"),
    "[now encrypted in secrets.json: anthropic.api_key]\n",
    "the copy keeps its place and no longer holds the key",
  );
  assert.match(listed.stderr, /encrypted now, and were taken out of 1 older copies/);
  const unknown = await run("secret", "set", "made.up");
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /unknown secret made\.up/);
}

async function serverAnswering(
  status: object,
): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer((_request, response): void => {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(status));
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const { port } = server.address() as AddressInfo;
  return {
    port,
    close: async (): Promise<void> => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("test_a_start_beside_an_older_luxebots_on_the_same_home_changes_nothing_and_says_to_quit_it", async (): Promise<void> => {
  freshHome();
  const root = homeDir();
  mkdirSync(root, { recursive: true });
  const olderGitFile = JSON.stringify({ hosts: { github: { poll_s: 60 } } });
  writeFileSync(path.join(root, "git.json"), olderGitFile);
  const older = await serverAnswering({ repo: "/somewhere", repos: [] });
  try {
    writeRecord({ pid: process.ppid, port: older.port, kind: "server" });
    const refused = await run("secret", "list");
    assert.equal(refused.code, 1);
    assert.match(
      refused.stderr,
      /an older luxebots still works in this home: a server \(pid \d+\)/,
    );
    assert.equal(readFileSync(path.join(root, "git.json"), "utf-8"), olderGitFile);
    assert.equal(existsSync(path.join(root, "data-format")), false, "nothing was converted");
  } finally {
    await older.close();
  }
  dropRecord(process.ppid);
  const afterItQuit = await run("secret", "list");
  assert.equal(afterItQuit.code, 0);
  assert.equal(existsSync(path.join(root, "data-format")), true, "converted once it is alone");
});

test("test_a_command_beside_a_running_app_leaves_a_plain_store_plain_and_seals_it_once_alone", async (): Promise<void> => {
  freshHome();
  const root = homeDir();
  mkdirSync(root, { recursive: true });
  const plain = Secrets.inHome(root);
  plain.set("telegram.token", "a-token-the-running-app-reads");
  const running = await serverAnswering({ project: "/somewhere", projects: [] });
  try {
    writeRecord({ pid: process.ppid, port: running.port, kind: "server" });
    const beside = await run("secret", "list");
    assert.equal(beside.code, 0);
    assert.equal(JSON.parse(readFileSync(plain.file, "utf-8")).version, 1);
    assert.equal(plain.get("telegram.token"), "a-token-the-running-app-reads");
  } finally {
    await running.close();
  }
  dropRecord(process.ppid);
  const alone = await run("secret", "list");
  assert.equal(alone.code, 0);
  assert.equal(JSON.parse(readFileSync(plain.file, "utf-8")).version, 2);
  assert.ok(!readFileSync(plain.file, "utf-8").includes("a-token-the-running-app-reads"));
});

test("test_the_secret_commands_set_check_list_and_drop_without_ever_printing_a_value_and_every_start_moves_the_old_files", async (): Promise<void> => {
  await checkSetKeepsAValueWithoutPrintingIt();
  await checkSetChecksAKeyUnlessToldNotTo();
  await checkUnknownNamesAndActionsAreRefused();
  await checkListShowsStatesAndNoValue();
  await checkDropSaysWhetherItWasSet();
  await checkTheNextStartMovesOldKeyFiles();
});

test("test_every_command_seals_the_home_the_one_that_adds_users_too", async () => {
  const home = path.join(temporaryFolder(), "home");
  await withEnv({ LUXEBOTS_HOME: home }, async () => {
    mock.method(console, "log", () => {});
    try {
      assert.equal(await main(["user", "list"]), 0);
    } finally {
      mock.restoreAll();
    }
    if (process.platform === "win32") {
      const rights = execFileSync("icacls", [home], { encoding: "utf-8" });
      assert.doesNotMatch(rights, /Authenticated Users|BUILTIN\\Users|Everyone/);
    } else {
      assert.equal(statSync(home).mode & 0o777, 0o700);
    }
  });
});
