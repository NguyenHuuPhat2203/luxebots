import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { shutdown } from "../src/cli.ts";

test("test_shutdown_closes_the_server_and_returns_within_its_bound_when_stop_never_settles", async () => {
  const server = createServer((_req, res) => res.write("open stream"));
  await once(server.listen(0, "127.0.0.1"), "listening");
  const started = performance.now();
  await shutdown(server, () => new Promise<void>(() => {}), 100);
  assert.ok(performance.now() - started < 2000);
  assert.equal(server.listening, false);
});

test("test_shutdown_waits_for_a_stop_that_ends_in_time_and_survives_one_that_fails", async () => {
  const server = createServer();
  await once(server.listen(0, "127.0.0.1"), "listening");
  let stopped = false;
  await shutdown(server, async () => {
    stopped = true;
  });
  assert.ok(stopped);
  const again = createServer();
  await once(again.listen(0, "127.0.0.1"), "listening");
  await shutdown(again, () => Promise.reject(new Error("boom")));
});
