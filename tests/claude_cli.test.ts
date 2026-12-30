import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ClaudeAuth } from "../src/brains/auth.ts";
import { FakeBrain, UnsupportedRequestError } from "../src/brains/brain.ts";
import { ClaudeBrain, type QueryFn } from "../src/brains/claude.ts";
import { ClaudeCli, findClaude, MIN_CLAUDE } from "../src/brains/claude_cli.ts";
import { newBrainRequest } from "../src/core/domain.ts";
import { hourly, older, ownRelease, VERSION, versionIn } from "../src/core/release.ts";
import { Secrets } from "../src/core/secrets.ts";
import type { StatusBody } from "../src/core/wire.ts";
import { personalApp, startServer, tmpDir, withEnv } from "./support/helpers.ts";

const answering = (text: string, status = 200) =>
  (async () => new Response(text, { status })) as typeof fetch;

/** A `claude` file whose fake runs say `version`; `update` changes it to `to`. */
function machine(init: { version: string | null; to?: string; exit?: number; stable?: string }) {
  const bin = path.join(tmpDir(), "claude.exe");
  writeFileSync(bin, "x");
  const ran: { args: string[]; env: NodeJS.ProcessEnv }[] = [];
  let version = init.version;
  const cli = new ClaudeCli({
    env: () => ({ CLAUDE_CONFIG_DIR: "luxebots-own" }),
    find: () => (version === null ? null : bin),
    run: async (_bin, args, opts) => {
      ran.push({ args, env: opts.env ?? {} });
      if (args[0] === "update" && init.to && !init.exit) {
        version = init.to;
        writeFileSync(bin, "updated");
        utimesSync(bin, 5, 5);
      }
      const said = args[0] === "update" ? "checking for updates" : `${version} (Claude Code)`;
      return { code: init.exit ?? 0, output: `${said}\n` };
    },
    fetchFn: init.stable ? answering(init.stable) : answering("", 404),
  });
  return { bin, cli, ran, install: (v: string) => (version = v) };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

test("test_versions_are_compared_by_number_and_a_lookup_answers_at_once_and_asks_once_an_hour", async () => {
  assert.equal(versionIn("2.1.358 (Claude Code)\n"), "2.1.358");
  assert.equal(versionIn("v0.2.0"), "0.2.0");
  assert.equal(versionIn("<html>"), null);
  for (const [a, b, is] of [
    ["2.1.99", "2.1.330", true],
    ["2.1.330", "2.1.330", false],
    ["2.2.0", "2.1.330", false],
    ["1.9.9", "2.0.0", true],
  ] as const)
    assert.equal(older(a, b), is, `${a} < ${b}`);

  let now = 0;
  let asked = 0;
  let reply: () => Promise<Response> = async () => new Response("2.1.352");
  const ask: typeof fetch = async () => {
    asked++;
    return reply();
  };
  const latest = hourly("https://x", ask, () => now);
  assert.equal(latest(), null); // never waits
  await settled();
  assert.deepEqual([latest(), asked], ["2.1.352", 1]);
  now = 3_600_000;
  reply = async () => Promise.reject(new Error("offline"));
  latest();
  await settled();
  assert.deepEqual([latest(), asked], ["2.1.352", 2]); // the last answer is kept, and not asked again at once

  // a release is read by its tag, whatever its notes say
  const own = ownRelease(answering(JSON.stringify({ body: "fixes 9.9.9", tag_name: "v99.0.0" })));
  assert.deepEqual([own().version, own().newer], [VERSION, null]);
  await settled();
  await settled();
  assert.equal(own().newer, "99.0.0");
});

test("test_the_machines_claude_is_found_on_PATH_in_the_native_folder_or_behind_npms_shim_and_never_in_the_current_folder", async () => {
  const windows = process.platform === "win32";
  const name = windows ? "claude.EXE" : "claude"; // spelled as PATHEXT spells it
  const put = (dir: string, file = name) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, file), "x");
    return path.join(dir, file);
  };
  const [onPath, userHome, empty] = [tmpDir(), tmpDir(), tmpDir()];
  await withEnv({ PATH: empty, LUXEBOTS_CLAUDE: undefined }, async () => {
    assert.equal(findClaude(userHome), null);
    const native = put(path.join(userHome, ".local", "bin"));
    assert.equal(findClaude(userHome), native);
    const other = put(onPath);
    process.env.PATH = onPath;
    assert.equal(findClaude(userHome), other); // PATH first
    process.env.LUXEBOTS_CLAUDE = native;
    assert.equal(findClaude(userHome), native); // what the owner names wins
    process.env.LUXEBOTS_CLAUDE = path.join(empty, "nope");
    assert.equal(findClaude(userHome), null); // and is not guessed around
    assert.throws(() => new ClaudeCli().bin(), /LUXEBOTS_CLAUDE names .*nope/);
  });
  // a repo's own `claude` is not ours to run
  const cwd = process.cwd();
  const repo = tmpDir();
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
  const npm = tmpDir();
  put(npm, "claude.CMD");
  await withEnv({ PATH: npm, LUXEBOTS_CLAUDE: undefined }, async () => {
    assert.equal(findClaude(empty), null); // a shim with nothing behind it
    const exe = put(
      path.join(npm, "node_modules", "@anthropic-ai", "claude-code", "bin"),
      "claude.exe",
    );
    assert.equal(findClaude(empty), exe);
  });
});

test("test_a_missing_or_old_claude_code_refuses_runs_with_what_to_do_and_a_recent_one_is_what_runs_use", async () => {
  const asked: unknown[] = [];
  const query: QueryFn = (p) => {
    asked.push(p.options.pathToClaudeCodeExecutable);
    return (async function* () {})(); // no result: a BrainError
  };
  const request = newBrainRequest({ systemPrompt: "", instruction: "x", cwd: tmpDir() });
  const run = (cli: ClaudeCli) =>
    new ClaudeBrain({ query, cli }).run(request).catch((e: unknown) => e);

  const none = machine({ version: null });
  const missing = await run(none.cli);
  assert.ok(missing instanceof UnsupportedRequestError && missing.reason === "not_installed");
  assert.match(missing.message, /not installed on this machine: install it \(https:/);
  const auth = new ClaudeAuth(path.join(tmpDir(), "claude"), {
    cli: none.cli,
    secrets: Secrets.in(tmpDir()),
  });
  assert.equal(await auth.loggedIn(), false); // said, not thrown
  assert.match(String((await auth.status()).error), /not installed/);
  assert.equal(auth.runEnv().DISABLE_AUTOUPDATER, "1"); // an agent's run never updates the owner's install

  const old = await run(machine({ version: "2.1.99" }).cli);
  assert.ok(old instanceof UnsupportedRequestError && old.reason === "too_old");
  assert.match(old.message, new RegExp(`2\\.1\\.99 is too old.*${MIN_CLAUDE}.*/update`));
  assert.deepEqual(asked, []);

  none.install("99.0.0"); // installed meanwhile: found without a restart
  await run(none.cli);
  assert.deepEqual(asked, [none.bin]);
  await none.cli.version();
  assert.equal(none.ran.length, 1); // its version is asked once per file
  assert.equal(none.ran[0].env.CLAUDE_CONFIG_DIR, "luxebots-own");
});

test("test_an_update_runs_only_when_asked_and_no_agent_works_with_the_owners_environment_and_says_what_changed", async () => {
  const m = machine({ version: "2.1.340", to: "2.1.352", stable: "2.1.352" });
  await m.cli.view();
  await settled();
  assert.deepEqual(await m.cli.view(), {
    path: m.bin,
    version: "2.1.340",
    problem: null,
    newer: "2.1.352",
  });
  assert.ok(m.ran.every((r) => r.args[0] !== "update")); // looking changes nothing
  await withEnv({ CLAUDECODE: "1" }, async () => {
    const both = [m.cli.update(), m.cli.update()];
    await assert.rejects(both[1], /being updated already/);
    assert.equal(await both[0], "Claude Code updated: 2.1.340 → 2.1.352");
  });
  const { env } = m.ran.find((r) => r.args[0] === "update") ?? assert.fail("no update ran");
  assert.deepEqual(
    [env.CLAUDE_CONFIG_DIR, env.CLAUDECODE],
    [process.env.CLAUDE_CONFIG_DIR, undefined],
  );
  assert.equal((await m.cli.view()).newer, null);
  assert.equal(await machine({ version: "2.1.352" }).cli.update(), "checking for updates"); // nothing newer: its own words
  await assert.rejects(
    machine({ version: "2.1.340", exit: 1 }).cli.update(),
    /claude update exited with code 1: checking/,
  );
});

test("test_the_page_is_told_of_an_update_and_the_button_waits_until_no_agent_works", async () => {
  const m = machine({ version: "2.1.340", to: "2.1.352", stable: "2.1.352" });
  const auth = new ClaudeAuth(path.join(tmpDir(), "claude"), {
    cli: m.cli,
    secrets: Secrets.in(tmpDir()),
  });
  auth.loggedIn = async () => true;
  auth.status = async () => ({ loggedIn: true });
  const working = Promise.withResolvers<void>();
  const brain = new FakeBrain();
  const reply = brain.run.bind(brain);
  brain.run = async (...args) => {
    await working.promise;
    return reply(...args);
  };
  const { app, project } = personalApp(tmpDir(), brain, { auth });
  const server = await startServer(app);
  const send = async (url: string, body: unknown) => {
    const res = await fetch(server.url + url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await res.json()) as { ok: boolean; reply: string; status: { claudeCode: object } };
  };
  try {
    const status = async () =>
      (await (await fetch(`${server.url}/api/status`)).json()) as StatusBody;
    await status();
    await settled();
    assert.deepEqual([(await status()).setup, (await status()).updates], [null, true]);

    const turn = project.lobby.develop("hi", { chat: "", kit: null });
    await settled();
    await settled();
    const refused = await send("/api/account", { command: "/update" });
    assert.deepEqual([refused.ok, m.ran.some((r) => r.args[0] === "update")], [false, false]);
    assert.match(refused.reply, /an agent is working/);
    working.resolve();
    await turn.promise;

    const done = await send("/api/account", { command: "/update" });
    assert.equal(done.reply, "Claude Code updated: 2.1.340 → 2.1.352");
    assert.deepEqual(done.status.claudeCode, {
      path: m.bin,
      version: "2.1.352",
      problem: null,
      newer: null,
    });
  } finally {
    await server.close();
  }
});
