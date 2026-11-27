import assert from "node:assert/strict";
import { once } from "node:events";
import type { Readable } from "node:stream";
import { test } from "node:test";
import { exec, launch, stop } from "../src/std/proc.ts";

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

test("test_exec_hands_over_new_output_in_order_and_never_twice", async () => {
  // a real child that prints slowly: the 500 ms poll of its output file is what is tested
  const script =
    "let i = 0; const t = setInterval(() => { console.log('line ' + ++i + ' é'); if (i === 4) clearInterval(t); }, 300);";
  const seen: string[] = [];
  const done = await exec(process.execPath, ["-e", script], {
    ms: 10_000,
    onOutput: (text) => seen.push(text),
  });
  assert.equal(done.code, 0);
  assert.ok(seen.filter((s) => s !== "").length >= 2, "arrived in pieces, not once at the end");
  assert.equal(seen.join(""), done.output); // in order, none twice, none lost
});

test("test_exec_calls_on_output_on_every_poll_even_when_nothing_new_came", async () => {
  // a real child that prints once, then is silent for a while: the polls still come
  const script = "console.log('hi'); setTimeout(() => {}, 1800);";
  const seen: string[] = [];
  await exec(process.execPath, ["-e", script], { ms: 10_000, onOutput: (t) => seen.push(t) });
  assert.ok(seen.filter((s) => s === "").length >= 2, "silent polls reached the listener");
  assert.equal(seen.join(""), "hi\n");
});

test("test_a_throwing_on_output_does_not_replace_the_error_that_ended_the_run", async () => {
  const script = "console.log('hi'); setTimeout(() => {}, 30000);";
  await assert.rejects(
    exec(process.execPath, ["-e", script], {
      ms: 1000,
      onOutput: () => {
        throw new Error("listener broke");
      },
    }),
    { name: "TimeoutError" },
  );
});
