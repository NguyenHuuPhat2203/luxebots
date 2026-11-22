import assert from "node:assert/strict";
import { once } from "node:events";
import type { Readable } from "node:stream";
import { test } from "node:test";
import { launch, stop } from "../src/proc.ts";

test("test_stop_kills_a_child_that_ignores_sigterm_once_the_grace_is_over", {
  skip: process.platform === "win32",
}, async () => {
  const proc = await launch(
    process.execPath,
    ["-e", "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  await once(proc.stdout as Readable, "data"); // the handler is set
  await stop(proc, 200);
  assert.equal(proc.signalCode, "SIGKILL");
});
