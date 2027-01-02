import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";
import { test } from "node:test";
import { isAbort } from "../src/std/aio.ts";
import { launch, outputFile, runToEnd, stopProcessTree } from "../src/std/proc.ts";
import { temporaryFolder } from "./support/helpers.ts";

const NODE: string = process.execPath;

test("test_stop_kills_a_child_that_ignores_sigterm_once_the_grace_is_over", {
  skip: process.platform === "win32",
}, async () => {
  const proc = await launch(
    NODE,
    ["-e", "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  await once(proc.stdout as Readable, "data");
  await stopProcessTree(proc, 200);
  assert.equal(proc.signalCode, "SIGKILL");
});

test("test_exec_hands_over_new_output_in_order_and_never_twice_and_a_throwing_listener_does_not_end_the_run", async () => {
  const slow =
    "let i = 0; const t = setInterval(() => { console.log('line ' + ++i + ' é'); if (i === 4) clearInterval(t); }, 300);";
  const silent = "console.log('hi'); setTimeout(() => {}, 1800);";
  const forever = "console.log('hi'); setTimeout(() => {}, 30000);";
  const slowSeen: string[] = [];
  const silentSeen: string[] = [];
  const [slowDone, silentDone, broken] = await Promise.all([
    runToEnd(NODE, ["-e", slow], {
      timeoutMs: 10_000,
      onOutput: (text: string): number => slowSeen.push(text),
    }),
    runToEnd(NODE, ["-e", silent], {
      timeoutMs: 10_000,
      onOutput: (text: string): number => silentSeen.push(text),
    }),
    runToEnd(NODE, ["-e", forever], {
      timeoutMs: 1500,
      onOutput: () => {
        throw new Error("listener broke");
      },
    }).then(
      () => null,
      (error: unknown) => error,
    ),
  ]);
  assert.equal(slowDone.exitCode, 0);
  assert.ok(
    slowSeen.filter((text) => text !== "").length >= 2,
    "arrived in pieces, not once at the end",
  );
  assert.equal(slowSeen.join(""), slowDone.output);
  assert.equal(slowDone.output, "line 1 é\nline 2 é\nline 3 é\nline 4 é\n");
  assert.ok(
    silentSeen.filter((text) => text === "").length >= 2,
    "silent polls reached the listener",
  );
  assert.equal(silentSeen.join(""), "hi\n");
  assert.equal(silentDone.output, "hi\n");
  assert.equal((broken as Error).name, "TimeoutError");
});

test("test_exec_answers_the_exit_code_and_both_streams_in_order_and_refuses_what_cannot_run", async () => {
  const failing = await runToEnd(
    NODE,
    ["-e", "console.log('out'); console.error('err'); process.exit(3)"],
    { timeoutMs: 10_000 },
  );
  assert.equal(failing.exitCode, 3);
  assert.equal(failing.output, "out\nerr\n");
  const where = temporaryFolder();
  const place = await runToEnd(
    NODE,
    ["-e", "console.log(process.cwd() + '|' + process.env.LX_PROBE)"],
    {
      timeoutMs: 10_000,
      cwd: where,
      env: { ...process.env, LX_PROBE: "tiếng Việt" },
    },
  );
  assert.ok(place.output.trim().endsWith("|tiếng Việt"));
  assert.equal(path.basename(place.output.split("|")[0]), path.basename(where));
  assert.equal((await runToEnd(NODE, ["-e", ""], { timeoutMs: 10_000 })).output, "");
  assert.equal(
    (await runToEnd(NODE, ["-e", "process.kill(process.pid, 'SIGKILL')"], { timeoutMs: 10_000 }))
      .exitCode,
    process.platform === "win32" ? 1 : null,
  );

  await assert.rejects(runToEnd("no-such-program-luxebots", [], { timeoutMs: 10_000 }), {
    code: "ENOENT",
  });
  await assert.rejects(runToEnd(NODE, ["-e", "setTimeout(() => {}, 30000)"], { timeoutMs: 200 }), {
    name: "TimeoutError",
  });
  const controller = new AbortController();
  const aborted = runToEnd(NODE, ["-e", "setTimeout(() => {}, 30000)"], {
    timeoutMs: 60_000,
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(aborted, isAbort);

  if (process.platform === "win32") {
    const script = path.join(temporaryFolder(), "echo it.cmd");
    writeFileSync(script, "@echo off\r\necho got %~1\r\n");
    const batch = await runToEnd(script, ["a b"], { timeoutMs: 10_000 });
    assert.equal(batch.exitCode, 0);
    assert.equal(batch.output.trim(), "got a b");
  }
});

test("test_a_sink_keeps_what_was_written_and_hands_a_character_cut_by_a_read_over_once_it_is_whole", () => {
  const out = outputFile();
  try {
    assert.equal(out.readNew(), "");
    writeSync(out.descriptor, "abc ");
    assert.equal(out.readNew(), "abc ");
    const bytes = Buffer.from("é");
    writeSync(out.descriptor, bytes.subarray(0, 1));
    assert.equal(out.readNew(), "");
    writeSync(out.descriptor, bytes.subarray(1));
    writeSync(out.descriptor, " tiếng Việt 😀");
    assert.equal(out.readNew(), "é tiếng Việt 😀");
    assert.equal(out.readNew(), "");
    assert.equal(out.readAll(), "abc é tiếng Việt 😀");
  } finally {
    out.dispose();
    out.dispose();
  }
});
