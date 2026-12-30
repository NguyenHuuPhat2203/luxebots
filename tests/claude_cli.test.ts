import assert from "node:assert/strict";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ClaudeAuth } from "../src/brains/auth.ts";
import { FakeBrain, UnsupportedRequestError } from "../src/brains/brain.ts";
import { ClaudeBrain, type QueryFunction } from "../src/brains/claude.ts";
import { ClaudeCli, findClaude, MIN_CLAUDE } from "../src/brains/claude_cli.ts";
import { newBrainRequest } from "../src/core/domain.ts";
import {
  hourlyLookup,
  isOlderVersion,
  ownRelease,
  VERSION,
  versionIn,
} from "../src/core/release.ts";
import { Secrets } from "../src/core/secrets.ts";
import type { StatusBody } from "../src/core/wire.ts";
import type { runToEnd } from "../src/std/proc.ts";
import { personalApp, startServer, temporaryFolder, withEnv } from "./support/helpers.ts";

const answering = (text: string, status: number = 200): typeof fetch =>
  (async () => new Response(text, { status })) as typeof fetch;

interface MachineSetup {
  version: string | null;
  updatesTo?: string;
  exit?: number;
  stable?: string;
}

interface Machine {
  bin: string;
  cli: ClaudeCli;
  ran: { args: string[]; env: NodeJS.ProcessEnv }[];
  install: (installed: string) => void;
  searches: (string | null)[];
}

function machine(init: MachineSetup): Machine {
  const bin = path.join(temporaryFolder(), "claude.exe");
  writeFileSync(bin, "x");
  const ran: { args: string[]; env: NodeJS.ProcessEnv }[] = [];
  let version = init.version;
  const searches: (string | null)[] = [];
  const cli = new ClaudeCli({
    env: (): Record<string, string> => ({ CLAUDE_CONFIG_DIR: "luxebots-own" }),
    find: (): string | null => {
      searches.push(version);
      return version === null ? null : bin;
    },
    run: async (
      _bin: string,
      args: string[],
      options: Parameters<typeof runToEnd>[2],
    ): Promise<{ exitCode: number; output: string }> => {
      ran.push({ args, env: options.env ?? {} });
      if (args[0] === "update" && init.updatesTo && !init.exit) {
        version = init.updatesTo;
        writeFileSync(bin, "updated");
        utimesSync(bin, 5, 5);
      }
      const said = args[0] === "update" ? "checking for updates" : `${version} (Claude Code)`;
      return { exitCode: init.exit ?? 0, output: `${said}\n` };
    },
    fetchFn: init.stable ? answering(init.stable) : answering("", 404),
  });
  return {
    bin,
    cli,
    ran,
    searches,
    install: (installed: string): void => {
      version = installed;
    },
  };
}

const settled = (): Promise<unknown> => new Promise((resolve) => setImmediate(resolve));

test("test_versions_are_compared_by_number_and_a_lookup_answers_at_once_and_asks_once_an_hour", async () => {
  assert.equal(versionIn("2.1.358 (Claude Code)\n"), "2.1.358");
  assert.equal(versionIn("v0.2.0"), "0.2.0");
  assert.equal(versionIn("<html>"), null);
  for (const [earlier, later, isOlder] of [
    ["2.1.99", "2.1.330", true],
    ["2.1.330", "2.1.330", false],
    ["2.2.0", "2.1.330", false],
    ["1.9.9", "2.0.0", true],
  ] as const)
    assert.equal(isOlderVersion(earlier, later), isOlder, `${earlier} < ${later}`);

  let now = 0;
  let asked = 0;
  let reply: () => Promise<Response> = async (): Promise<Response> => new Response("2.1.352");
  const ask: typeof fetch = async (): Promise<Response> => {
    asked++;
    return reply();
  };
  const latest = hourlyLookup("https://x", ask, (): number => now);
  assert.equal(latest(), null);
  await settled();
  assert.deepEqual([latest(), asked], ["2.1.352", 1]);
  now = 3_600_000;
  reply = async (): Promise<Response> => Promise.reject(new Error("offline"));
  latest();
  await settled();
  assert.deepEqual([latest(), asked], ["2.1.352", 2]);

  const own = ownRelease(answering(JSON.stringify({ body: "fixes 9.9.9", tag_name: "v99.0.0" })));
  assert.deepEqual([own().version, own().newer], [VERSION, null]);
  await settled();
  await settled();
  assert.equal(own().newer, "99.0.0");
});

test("test_the_machines_claude_is_found_on_PATH_in_the_native_folder_or_behind_npms_shim_and_never_in_the_current_folder", async () => {
  const windows = process.platform === "win32";
  const name = windows ? "claude.EXE" : "claude";
  const put = (dir: string, file: string = name): string => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, file), "x");
    return path.join(dir, file);
  };
  const [onPath, userHome, empty] = [temporaryFolder(), temporaryFolder(), temporaryFolder()];
  await withEnv({ PATH: empty, LUXEBOTS_CLAUDE: undefined }, async () => {
    assert.equal(findClaude(userHome), null);
    const native = put(path.join(userHome, ".local", "bin"));
    assert.equal(findClaude(userHome), native);
    const other = put(onPath);
    process.env.PATH = onPath;
    assert.equal(findClaude(userHome), other);
    process.env.LUXEBOTS_CLAUDE = native;
    assert.equal(findClaude(userHome), native);
    process.env.LUXEBOTS_CLAUDE = path.join(empty, "nope");
    assert.equal(findClaude(userHome), null);
    assert.throws(() => new ClaudeCli().programPath(), /LUXEBOTS_CLAUDE names .*nope/);
  });
  const cwd = process.cwd();
  const repo = temporaryFolder();
  put(repo);
  process.chdir(repo);
  try {
    await withEnv({ PATH: empty, LUXEBOTS_CLAUDE: undefined }, async () =>
      assert.equal(findClaude(empty), null),
    );
  } finally {
    process.chdir(cwd);
  }
  if (!windows) return;
  const npm = temporaryFolder();
  put(npm, "claude.CMD");
  await withEnv({ PATH: npm, LUXEBOTS_CLAUDE: undefined }, async () => {
    assert.equal(findClaude(empty), null);
    const exe = put(
      path.join(npm, "node_modules", "@anthropic-ai", "claude-code", "bin"),
      "claude.exe",
    );
    assert.equal(findClaude(empty), exe);
  });
});

test("test_a_missing_or_old_claude_code_refuses_runs_with_what_to_do_and_a_recent_one_is_what_runs_use", async () => {
  const asked: unknown[] = [];
  const query: QueryFunction = (call: Parameters<QueryFunction>[0]) => {
    asked.push(call.options.pathToClaudeCodeExecutable);
    return (async function* () {})();
  };
  const request = newBrainRequest({ systemPrompt: "", instruction: "x", cwd: temporaryFolder() });
  const run = (cli: ClaudeCli): Promise<unknown> =>
    new ClaudeBrain({ query, cli }).run(request).catch((e: unknown) => e);

  const none = machine({ version: null });
  const missing = await run(none.cli);
  assert.ok(missing instanceof UnsupportedRequestError && missing.reason === "not_installed");
  assert.match(missing.message, /not installed on this machine: install it \(https:/);
  const auth = new ClaudeAuth(path.join(temporaryFolder(), "claude"), {
    cli: none.cli,
    secrets: Secrets.inHome(temporaryFolder()),
  });
  assert.equal(await auth.loggedIn(), false);
  assert.match(String((await auth.status()).error), /not installed/);
  assert.equal(auth.runEnv().DISABLE_AUTOUPDATER, "1");

  const old = await run(machine({ version: "2.1.99" }).cli);
  assert.ok(old instanceof UnsupportedRequestError && old.reason === "too_old");
  assert.match(old.message, new RegExp(`2\\.1\\.99 is too old.*${MIN_CLAUDE}.*/update`));
  assert.deepEqual(asked, []);

  none.install("99.0.0");
  await run(none.cli);
  assert.deepEqual(asked, [none.bin]);
  await none.cli.version();
  assert.equal(none.ran.length, 1);
  assert.equal(none.ran[0].env.CLAUDE_CONFIG_DIR, "luxebots-own");
});

test("test_an_update_runs_only_when_asked_and_no_agent_works_with_the_owners_environment_and_says_what_changed", async () => {
  const installed = machine({ version: "2.1.340", updatesTo: "2.1.352", stable: "2.1.352" });
  await installed.cli.view();
  await settled();
  assert.deepEqual(await installed.cli.view(), {
    path: installed.bin,
    version: "2.1.340",
    problem: null,
    newer: "2.1.352",
  });
  assert.ok(installed.ran.every((r) => r.args[0] !== "update"));
  await withEnv({ CLAUDECODE: "1" }, async () => {
    const both = [installed.cli.update(), installed.cli.update()];
    await assert.rejects(both[1], /being updated already/);
    assert.equal(await both[0], "Claude Code updated: 2.1.340 → 2.1.352");
  });
  const { env } = installed.ran.find((r) => r.args[0] === "update") ?? assert.fail("no update ran");
  assert.deepEqual(
    [env.CLAUDE_CONFIG_DIR, env.CLAUDECODE],
    [process.env.CLAUDE_CONFIG_DIR, undefined],
  );
  assert.equal((await installed.cli.view()).newer, null);
  assert.equal(await machine({ version: "2.1.352" }).cli.update(), "checking for updates");
  await assert.rejects(
    machine({ version: "2.1.340", exit: 1 }).cli.update(),
    /claude update exited with code 1: checking/,
  );
});

test("test_the_page_is_told_of_an_update_and_the_button_waits_until_no_agent_works", async () => {
  const installed = machine({ version: "2.1.340", updatesTo: "2.1.352", stable: "2.1.352" });
  const auth = new ClaudeAuth(path.join(temporaryFolder(), "claude"), {
    cli: installed.cli,
    secrets: Secrets.inHome(temporaryFolder()),
  });
  auth.loggedIn = async (): Promise<boolean> => true;
  auth.status = async (): Promise<{ loggedIn: boolean }> => ({ loggedIn: true });
  const working = Promise.withResolvers<void>();
  const brain = new FakeBrain();
  const reply = brain.run.bind(brain);
  brain.run = async (...args: Parameters<FakeBrain["run"]>): ReturnType<FakeBrain["run"]> => {
    await working.promise;
    return reply(...args);
  };
  const { app, project } = personalApp(temporaryFolder(), brain, { auth });
  const server = await startServer(app);
  const send = async (
    url: string,
    body: unknown,
  ): Promise<{ ok: boolean; reply: string; status: { claudeCode: object } }> => {
    const response = await fetch(server.url + url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await response.json()) as {
      ok: boolean;
      reply: string;
      status: { claudeCode: object };
    };
  };
  try {
    const status = async (): Promise<StatusBody> =>
      (await (await fetch(`${server.url}/api/status`)).json()) as StatusBody;
    await status();
    await settled();
    assert.deepEqual([(await status()).setup, (await status()).hasUpdates], [null, true]);

    const turn = project.lobby.develop("hi", { chat: "", kit: null });
    await settled();
    await settled();
    const refused = await send("/api/account", { command: "/update" });
    assert.deepEqual(
      [refused.ok, installed.ran.some((r) => r.args[0] === "update")],
      [false, false],
    );
    assert.match(refused.reply, /an agent is working/);
    working.resolve();
    await turn.promise;

    const done = await send("/api/account", { command: "/update" });
    assert.equal(done.reply, "Claude Code updated: 2.1.340 → 2.1.352");
    assert.deepEqual(done.status.claudeCode, {
      path: installed.bin,
      version: "2.1.352",
      problem: null,
      newer: null,
    });
  } finally {
    await server.close();
  }
});

test("test_the_program_is_searched_for_once_and_again_only_when_its_file_is_gone", async () => {
  const installed = machine({ version: "2.1.340" });
  for (let i = 0; i < 3; i++) {
    assert.equal(await installed.cli.problem(), null);
    assert.equal(installed.cli.programPath(), installed.bin);
  }
  assert.equal(installed.searches.length, 1);
  rmSync(installed.bin);
  installed.cli.programPath();
  assert.equal(installed.searches.length, 2);
});

test("test_a_stale_login_answers_at_once_and_one_shared_check_refreshes_it", async () => {
  let now = 0;
  const auth = new ClaudeAuth(path.join(temporaryFolder(), "claude"), {
    cli: machine({ version: "2.1.340" }).cli,
    secrets: Secrets.inHome(temporaryFolder()),
    now: (): number => now,
  });
  const checks: PromiseWithResolvers<{ loggedIn: boolean }>[] = [];
  auth.status = (): Promise<{ loggedIn: boolean }> => {
    const check = Promise.withResolvers<{ loggedIn: boolean }>();
    checks.push(check);
    return check.promise;
  };
  const first = [auth.loggedIn(), auth.loggedIn()];
  checks[0]?.resolve({ loggedIn: true });
  assert.deepEqual(await Promise.all(first), [true, true]);
  assert.equal(checks.length, 1);

  now = 60_000;
  assert.deepEqual([await auth.loggedIn(), await auth.loggedIn()], [true, true]);
  assert.equal(checks.length, 2);
  checks[1]?.resolve({ loggedIn: false });
  await settled();
  assert.equal(await auth.loggedIn(), false);
});
