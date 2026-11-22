import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { ClaudeAuth, KEY_ENV } from "../src/auth.ts";
import { tmpDir } from "./helpers.ts";

type Ran = { code: number | null; output: string };
type Seam = { run: (...args: string[]) => Promise<Ran>; login: unknown };
type Statics = { bin: () => string };

/** `fn` with `fetch` answering HTTP `status`, then the real one back. */
async function withFetch(status: number, fn: () => Promise<void>): Promise<void> {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status })) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
}

/** A `claude` that runs `js` with node; `fn` runs with `ClaudeAuth` pointed at it. */
async function withFakeBin(js: string, fn: () => Promise<void>): Promise<void> {
  const dir = tmpDir();
  const script = path.join(dir, "fake.js");
  writeFileSync(script, js);
  const win = process.platform === "win32";
  const bin = path.join(dir, win ? "fake.cmd" : "fake.sh");
  writeFileSync(
    bin,
    win
      ? `@"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
  );
  chmodSync(bin, 0o755);
  const statics = ClaudeAuth as unknown as Statics;
  const real = statics.bin;
  statics.bin = () => bin;
  try {
    await fn();
  } finally {
    statics.bin = real;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("test_set_api_key_throws_when_the_subscription_logout_fails_and_writes_no_key", async () => {
  const a = new ClaudeAuth(path.join(tmpDir(), "claude"));
  (a as unknown as Seam).run = async () => ({ code: 1, output: "boom\n" });
  await withFetch(200, async () => {
    await assert.rejects(a.setApiKey("sk-ant-good"), /logout exited with code 1: boom/);
  });
  assert.ok(!existsSync(a.keyFile));
  assert.equal(a.env[KEY_ENV], "");
});

test("test_run_returns_the_exit_code_and_the_output_of_the_cli", async () => {
  await withFakeBin("console.log('nope'); console.error('sorry'); process.exit(3)", async () => {
    const a = new ClaudeAuth(path.join(tmpDir(), "claude"));
    const out = await (a as unknown as Seam).run("auth", "logout");
    assert.equal(out.code, 3);
    assert.ok(out.output.includes("nope") && out.output.includes("sorry"), out.output);
    await withFetch(200, async () => {
      await assert.rejects(a.setApiKey("sk-ant-good"), /exited with code 3: nope/);
    });
    assert.ok(!existsSync(a.keyFile));
  });
});

test("test_run_stops_a_cli_that_outlives_its_time_limit", async () => {
  const pidFile = path.join(tmpDir(), "pid");
  const js = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`;
  await withFakeBin(js, async () => {
    const a = new ClaudeAuth(path.join(tmpDir(), "claude"), 1500);
    await assert.rejects(a.status(), (e) => (e as Error).name === "TimeoutError");
    const pid = Number(readFileSync(pidFile, "utf-8"));
    for (let i = 0; i < 60 && alive(pid); i++) await delay(50);
    assert.ok(!alive(pid), "the cli is still running");
  });
});

function counting(a: ClaudeAuth, loggedIn: boolean): string[][] {
  const calls: string[][] = [];
  (a as unknown as Seam).run = async (...args) => {
    calls.push(args);
    return { code: 0, output: JSON.stringify({ loggedIn }) };
  };
  return calls;
}

test("test_logged_in_runs_the_cli_once_for_calls_close_together", async () => {
  const a = new ClaudeAuth(path.join(tmpDir(), "claude"));
  const calls = counting(a, true);
  assert.equal(await a.loggedIn(), true);
  assert.equal(await a.loggedIn(), true);
  assert.equal(calls.length, 1);
});

test("test_every_credential_change_makes_logged_in_ask_again", async () => {
  const a = new ClaudeAuth(path.join(tmpDir(), "claude"));
  const calls = counting(a, true);
  let asked = 0;
  const askedAgain = async (what: string) => {
    const before = calls.length;
    await a.loggedIn();
    assert.equal(calls.length, before + 1, what);
    asked++;
  };
  await a.loggedIn(); // fills the cache
  assert.equal(calls.length, 1);

  await a.logout(); // runs `auth logout`
  await askedAgain("logout");
  a.dropApiKey();
  await askedAgain("dropApiKey");
  await withFetch(200, () => a.setApiKey("sk-ant-good"));
  await askedAgain("setApiKey");
  (a as unknown as Seam).login = { stdin: { end() {} }, exitCode: 0, signalCode: null };
  await a.submitCode("123");
  await askedAgain("submitCode");
  assert.equal(asked, 4);
});

test("test_a_logged_in_that_started_before_a_credential_change_does_not_keep_its_answer", async () => {
  const a = new ClaudeAuth(path.join(tmpDir(), "claude"));
  let release: () => void = () => {};
  const held = new Promise<void>((ok) => {
    release = ok;
  });
  let calls = 0;
  (a as unknown as Seam).run = async () => {
    calls++;
    if (calls === 1) await held; // the first ask is still running when the key is dropped
    return { code: 0, output: JSON.stringify({ loggedIn: calls === 1 }) };
  };
  const stale = a.loggedIn();
  a.dropApiKey();
  release();
  assert.equal(await stale, true); // its own answer, from before the change
  assert.equal(await a.loggedIn(), false); // but not kept: the next ask runs the cli again
  assert.equal(calls, 2);
});
