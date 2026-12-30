import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";
import { test } from "node:test";
import { isAbort } from "../src/std/aio.ts";
import { launch, outputFile, runToEnd, stopProcessTree } from "../src/std/proc.ts";
import { tmpDir } from "./support/helpers.ts";

const NODE = process.execPath;

test("test_stop_kills_a_child_that_ignores_sigterm_once_the_grace_is_over", {
  skip: process.platform === "win32",
}, async () => {
  const proc = await launch(
    NODE,
    ["-e", "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  await once(proc.stdout as Readable, "data"); // the handler is set
  await stopProcessTree(proc, 200);
  assert.equal(proc.signalCode, "SIGKILL");
});

test("test_exec_hands_over_new_output_in_order_and_never_twice_and_a_throwing_listener_does_not_end_the_run", async () => {
  // real children that print slowly: the 500 ms poll of the output file is what is tested; the
  // three run side by side
  const slow =
    "let i = 0; const t = setInterval(() => { console.log('line ' + ++i + ' é'); if (i === 4) clearInterval(t); }, 300);";
  const silent = "console.log('hi'); setTimeout(() => {}, 1800);";
  const forever = "console.log('hi'); setTimeout(() => {}, 30000);";
  const slowSeen: string[] = [];
  const silentSeen: string[] = [];
  const [slowDone, silentDone, broken] = await Promise.all([
    runToEnd(NODE, ["-e", slow], { ms: 10_000, onOutput: (text) => slowSeen.push(text) }),
    runToEnd(NODE, ["-e", silent], { ms: 10_000, onOutput: (text) => silentSeen.push(text) }),
    runToEnd(NODE, ["-e", forever], {
      ms: 1500,
      onOutput: () => {
        throw new Error("listener broke");
      },
    }).then(
      () => null,
      (e: unknown) => e,
    ),
  ]);
  assert.equal(slowDone.code, 0);
  assert.ok(slowSeen.filter((s) => s !== "").length >= 2, "arrived in pieces, not once at the end");
  assert.equal(slowSeen.join(""), slowDone.output); // in order, none twice, none lost
  assert.equal(slowDone.output, "line 1 é\nline 2 é\nline 3 é\nline 4 é\n");
  // a child that prints once and is then silent: the polls still come, with nothing new
  assert.ok(silentSeen.filter((s) => s === "").length >= 2, "silent polls reached the listener");
  assert.equal(silentSeen.join(""), "hi\n");
  assert.equal(silentDone.output, "hi\n");
  // a listener that throws does not replace the error that ended the run
  assert.equal((broken as Error).name, "TimeoutError");
});

test("test_exec_answers_the_exit_code_and_both_streams_in_order_and_refuses_what_cannot_run", async () => {
  const failing = await runToEnd(
    NODE,
    ["-e", "console.log('out'); console.error('err'); process.exit(3)"],
    { ms: 10_000 },
  );
  assert.equal(failing.code, 3);
  assert.equal(failing.output, "out\nerr\n"); // stdout and stderr together, as written
  const where = tmpDir();
  const place = await runToEnd(
    NODE,
    ["-e", "console.log(process.cwd() + '|' + process.env.LX_PROBE)"],
    {
      ms: 10_000,
      cwd: where,
      env: { ...process.env, LX_PROBE: "tiếng Việt" },
    },
  );
  assert.ok(place.output.trim().endsWith("|tiếng Việt"));
  assert.equal(path.basename(place.output.split("|")[0]), path.basename(where));
  assert.equal((await runToEnd(NODE, ["-e", ""], { ms: 10_000 })).output, ""); // no output, a clean end
  assert.equal(
    (await runToEnd(NODE, ["-e", "process.kill(process.pid, 'SIGKILL')"], { ms: 10_000 })).code,
    process.platform === "win32" ? 1 : null, // by a signal: no code (Windows has no such thing)
  );

  await assert.rejects(runToEnd("no-such-program-luxebots", [], { ms: 10_000 }), {
    code: "ENOENT",
  });
  await assert.rejects(runToEnd(NODE, ["-e", "setTimeout(() => {}, 30000)"], { ms: 200 }), {
    name: "TimeoutError",
  });
  const ac = new AbortController();
  const aborted = runToEnd(NODE, ["-e", "setTimeout(() => {}, 30000)"], {
    ms: 60_000,
    signal: ac.signal,
  });
  ac.abort(); // the tree is stopped, and the rejection is an abort
  await assert.rejects(aborted, isAbort);

  if (process.platform === "win32") {
    // a .cmd is run through cmd.exe, its arguments quoted
    const script = path.join(tmpDir(), "echo it.cmd");
    writeFileSync(script, "@echo off\r\necho got %~1\r\n");
    const batch = await runToEnd(script, ["a b"], { ms: 10_000 });
    assert.equal(batch.code, 0);
    assert.equal(batch.output.trim(), "got a b");
  }
});

test("test_a_sink_keeps_what_was_written_and_hands_a_character_cut_by_a_read_over_once_it_is_whole", () => {
  const out = outputFile();
  try {
    assert.equal(out.fresh(), "");
    writeSync(out.fd, "abc ");
    assert.equal(out.fresh(), "abc ");
    const bytes = Buffer.from("é");
    writeSync(out.fd, bytes.subarray(0, 1)); // half of a two-byte character
    assert.equal(out.fresh(), ""); // it waits for its rest
    writeSync(out.fd, bytes.subarray(1));
    writeSync(out.fd, " tiếng Việt 😀");
    assert.equal(out.fresh(), "é tiếng Việt 😀");
    assert.equal(out.fresh(), "");
    assert.equal(out.read(), "abc é tiếng Việt 😀"); // all of it, however much was handed over
  } finally {
    out.dispose();
    out.dispose(); // twice is the same
  }
});
