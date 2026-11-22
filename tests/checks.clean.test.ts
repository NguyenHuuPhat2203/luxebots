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
import { FILE } from "../src/flow.ts";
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

test("test_serve_aborted_while_the_app_starts_rejects_before_the_boot_timeout_and_stops_the_app", async () => {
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
  ac.abort();
  // The boot timeout is 60 s: a serve that ignored the signal would still be waiting after 20 s.
  const stopTimer = new AbortController();
  const waited = await Promise.race([
    verdict,
    delay(20_000, "still waiting", { signal: stopTimer.signal }),
  ]).finally(() => stopTimer.abort());
  assert.equal(waited, "aborted");
  assert.ok(await within(15_000, () => !alive(pid)), "the app is still running");
});

test("test_load_names_what_is_missing_and_a_number_that_is_not_one", () => {
  const dir = tmpDir();
  mkdirSync(path.join(dir, ".luxebots"));
  const file = path.join(dir, FILE);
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
      (e) => e instanceof ValueError && e.message === `${FILE}: ${msg}`,
      bad,
    );
  }
});

test("test_load_refuses_a_change_gate_pattern_that_cannot_match", () => {
  const dir = tmpDir();
  mkdirSync(path.join(dir, ".luxebots"));
  writeFileSync(path.join(dir, FILE), '[change_gate]\npaths = ["[z-a].py"]\n', "utf-8");
  assert.throws(
    () => checks.load(dir),
    (e) =>
      e instanceof ValueError && e.message.includes("change_gate.paths: bad pattern '[z-a].py'"),
  );
});
