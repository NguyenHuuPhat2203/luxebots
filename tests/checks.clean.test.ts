import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { isAbort } from "../src/aio.ts";
import * as checks from "../src/checks.ts";
import { ValueError } from "../src/compat.ts";
import { tmpDir } from "./helpers.ts";

const NODE = process.execPath.replaceAll("\\", "/");

async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  await new Promise((ok) => server.close(ok));
  return port;
}

/** Poll `until` every 50 ms for at most `ms`. */
async function within(ms: number, until: () => boolean): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await delay(50)) if (until()) return true;
  return until();
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("test_serve_aborted_while_the_app_starts_rejects_fast_and_stops_the_app", async () => {
  const dir = tmpDir();
  const pidFile = path.join(dir, "pid");
  // The app never listens: serve sits in its wait for the url to answer.
  const script = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`;
  const stage: checks.Staging = {
    argv: [NODE, "-e", script],
    url: `http://127.0.0.1:${await freePort()}`,
    env: {},
    timeout: 60,
  };
  const ac = new AbortController();
  const served = checks.serve(dir, stage, async () => {}, ac.signal);
  const verdict = served.then(
    () => "resolved",
    (e) => (isAbort(e) ? "aborted" : `rejected: ${e}`),
  );
  assert.ok(
    await within(10_000, () => existsSync(pidFile) && readFileSync(pidFile, "utf-8") !== ""),
  );
  const pid = Number(readFileSync(pidFile, "utf-8"));
  const asked = Date.now();
  ac.abort();
  assert.equal(await verdict, "aborted");
  assert.ok(Date.now() - asked < 1000, `took ${Date.now() - asked} ms`);
  assert.ok(await within(3000, () => !alive(pid)), "the app is still running");
});

test("test_load_names_what_is_missing_and_a_number_that_is_not_one", () => {
  const dir = tmpDir();
  mkdirSync(path.join(dir, ".luxebots"));
  const file = path.join(dir, checks.FILE);
  for (const [bad, msg] of [
    ["[checks.tests]\ntimeout = 5\n", "checks.tests: no run"],
    ['[staging]\nurl = "http://x"\n', "staging: no run"],
    ['[staging]\nrun = "x"\n', "staging: no url"],
    [
      '[checks.tests]\nrun = "x"\ntimeout = "5"\n',
      'checks.tests.timeout: a number of seconds, not "5"',
    ],
    [
      '[staging]\nrun = "x"\nurl = "http://x"\ntimeout = true\n',
      "staging.timeout: a number of seconds, not true",
    ],
  ] as const) {
    writeFileSync(file, bad);
    assert.throws(
      () => checks.load(dir),
      (e) => e instanceof ValueError && e.message === `${checks.FILE}: ${msg}`,
      bad,
    );
  }
});

test("test_flow_and_the_state_machine_pull_in_no_file_or_process_code", () => {
  const src = path.resolve(import.meta.dirname, "..", "src");
  const imports = (rel: string) =>
    [...readFileSync(path.join(src, rel), "utf-8").matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(imports("flow.ts"), []);
  const state = imports("orchestrator/state.ts");
  assert.ok(!state.some((i) => /checks|proc|child_process/.test(i)), state.join(", "));
});
