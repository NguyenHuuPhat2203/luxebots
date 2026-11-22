import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import * as checks from "../src/checks.ts";
import { FILE } from "../src/flow.ts";
import { tmpDir } from "./helpers.ts";

const NODE = process.execPath.replaceAll("\\", "/");

/** A free port of this machine: nothing listens on it once this returns. */
async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  await new Promise((ok) => server.close(ok));
  return port;
}

/** Whether something answers at `url`. */
const answers = (url: string): Promise<boolean> =>
  fetch(url).then(
    async (res) => {
      await res.body?.cancel();
      return true;
    },
    () => false,
  );

test("test_the_repos_app_runs_for_as_long_as_the_block_and_no_longer", async () => {
  const dir = tmpDir();
  const port = await freePort();
  const free = `http://127.0.0.1:${port}`;
  const script = `require('http').createServer((q, r) => r.end('hi')).listen(${port}, '127.0.0.1')`;
  mkdirSync(path.join(dir, ".luxebots"));
  writeFileSync(
    path.join(dir, FILE),
    `[staging]\nrun = ${JSON.stringify([NODE, "-e", script])}\nurl = "${free}"\nenv = { MODE = "test" }\n`,
  );
  const stage = checks.load(dir).staging;
  assert.ok(stage && stage.env.MODE === "test" && Object.keys(stage.env).length === 1);
  assert.equal(stage.timeout, 60);

  await checks.serve(dir, stage, async () => {
    assert.ok(await answers(free));
    await assert.rejects(
      checks.serve(dir, stage, async () => {}),
      (e) => e instanceof checks.StagingError && /already answers/.test(e.message),
    );
  });
  assert.ok(!(await answers(free)));
  const dies: checks.Staging = {
    argv: [NODE, "-e", "console.log('no such module'); process.exit(3)"],
    url: free,
    env: {},
    timeout: 60,
  };
  await assert.rejects(
    checks.serve(dir, dies, async () => {}),
    (e) => e instanceof checks.StagingError && /exited with code 3: no such module/.test(e.message),
  );
});
