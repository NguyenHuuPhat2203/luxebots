import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isAbort,
  Latch,
  Lock,
  Queue,
  Slots,
  sleep,
  spawn,
  untilAborted,
  withTimeout,
} from "../src/std/aio.ts";

const tick = () => new Promise<void>((r) => setImmediate(r));

test("test_waits_pass_their_value_and_end_with_an_abort_error_when_their_signal_aborts", async () => {
  // what is an abort error
  const c = new AbortController();
  c.abort();
  assert.equal(isAbort(c.signal.reason), true);
  assert.equal(isAbort(new DOMException("x", "AbortError")), true);
  assert.equal(isAbort(Object.assign(new Error("x"), { name: "AbortError" })), true);
  assert.equal(isAbort(Object.assign(new Error("x"), { code: "ABORT_ERR" })), true);
  assert.equal(isAbort(new Error("x")), false);
  assert.equal(isAbort(AbortSignal.timeout(1).reason), false);
  for (const not of [null, undefined, "AbortError", 0, {}, { name: "Other" }]) {
    assert.equal(isAbort(not), false, JSON.stringify(not));
  }

  // sleep: waits, then resolves; an abort, before or during the wait, is an abort error
  await sleep(5);
  const during = new AbortController();
  const p = sleep(10_000, during.signal);
  during.abort();
  await assert.rejects(p, isAbort);
  await assert.rejects(sleep(10_000, during.signal), isAbort);
  const custom = new AbortController();
  const q = sleep(10_000, custom.signal);
  custom.abort(new Error("custom reason")); // still an AbortError, the reason kept as its cause
  await assert.rejects(q, (e) => isAbort(e) && (e as Error).cause instanceof Error);

  // abortable: the value, or the abort; the promise itself keeps running
  assert.equal(await untilAborted(Promise.resolve(3)), 3);
  assert.equal(await untilAborted(Promise.resolve(4), new AbortController().signal), 4);
  const stop = new AbortController();
  const never = new Promise<number>(() => {});
  const waiting = untilAborted(never, stop.signal);
  stop.abort();
  await assert.rejects(waiting, isAbort);
  await assert.rejects(untilAborted(never, stop.signal), isAbort);
  await assert.rejects(untilAborted(Promise.reject(new Error("boom"))), /boom/);
  await assert.rejects(
    untilAborted(Promise.reject(new Error("late boom")), new AbortController().signal),
    /late boom/,
  );

  // timeout: the value in time, a TimeoutError past the limit, the promise's own error
  assert.equal(await withTimeout(Promise.resolve("ok"), 1000), "ok");
  await assert.rejects(withTimeout(new Promise(() => {}), 10), {
    name: "TimeoutError",
    message: "timed out after 10 ms",
  });
  await assert.rejects(withTimeout(Promise.reject(new Error("boom")), 1000), /boom/);
});

test("test_a_lock_lets_one_holder_in_at_a_time_in_arrival_order_and_is_freed_by_a_throw_or_an_abort", async () => {
  const lock = new Lock();
  const order: string[] = [];
  const run = (name: string, signal?: AbortSignal) =>
    lock.run(async () => {
      order.push(`${name}:in`);
      await sleep(5);
      order.push(`${name}:out`);
    }, signal);
  const gone = new AbortController();
  const all = Promise.all([run("a"), run("b", gone.signal), run("c")]);
  await tick();
  gone.abort(); // b gives up waiting for the lock: it never goes in, and c is not stuck behind it
  await assert.rejects(all, isAbort);
  await sleep(30);
  assert.deepEqual(order, ["a:in", "a:out", "c:in", "c:out"]);

  await assert.rejects(
    lock.run(async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.equal(await lock.run(async () => 1), 1); // released by the throw
  assert.deepEqual(await Promise.all([lock.run(async () => "x"), lock.run(async () => "y")]), [
    "x",
    "y",
  ]);
});

test("test_slots_let_in_as_many_as_the_limit_of_the_moment_in_order_and_an_abort_or_a_throw_leaves_none_taken", async () => {
  let limit = 2;
  const slots = new Slots(() => limit);
  const order: string[] = [];
  const told: number[] = [];
  const ends = new Map<string, () => void>();
  const run = (name: string, signal?: AbortSignal) =>
    slots.run(
      () => {
        order.push(name);
        return new Promise<void>((r) => ends.set(name, r));
      },
      signal,
      async (n) => void told.push(n),
    );
  const end = async (name: string) => {
    ends.get(name)?.();
    await tick();
  };
  const gone = new AbortController();
  const all = [run("a"), run("b"), run("c", gone.signal), run("d"), run("e")];
  const dropped = assert.rejects(all[2] as Promise<void>, isAbort);
  await tick();
  assert.deepEqual(
    [order, told],
    [
      ["a", "b"],
      [2, 2, 2],
    ],
  );
  gone.abort(); // it gives its place in the queue up
  await dropped;
  await end("a");
  assert.deepEqual(order, ["a", "b", "d"]);

  // lowered: two are still at work, so nobody goes in until one place is free under the new limit
  limit = 1;
  all.push(run("f"));
  await tick();
  await end("b");
  assert.deepEqual(order, ["a", "b", "d"]);
  await end("d");
  assert.deepEqual(order, ["a", "b", "d", "e"]);

  // raised: the one that comes lets the waiter in too
  limit = 3;
  all.push(run("g"));
  await tick();
  assert.deepEqual(order.slice(4).sort(), ["f", "g"]);
  for (const name of ["e", "f", "g"]) await end(name);
  await Promise.allSettled(all);

  limit = 1;
  const boom = async () => {
    throw new Error("boom");
  };
  await assert.rejects(slots.run(boom), /boom/);
  assert.equal(await slots.run(async () => 1), 1); // released by the throw

  // one place, held at once by someone a human waits for; lent out while that one only waits
  const ended = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  const seen: string[] = [];
  const held = slots.hold(async () => {
    await slots.hold(async () => void seen.push("over the limit"));
    await slots.away(() => answered.promise);
    seen.push("back");
    await ended.promise;
  });
  let rush = false;
  const line = ["x", "y", "z"].map((name) =>
    slots.run(
      async () => {
        seen.push(name);
        if (name === "x") {
          answered.resolve(); // the holder goes on while x has its place
          rush = true; // said of z while it is in the line already
        }
        await tick();
      },
      undefined,
      undefined,
      () => rush && name === "z",
    ),
  );
  await line[0];
  await tick();
  assert.deepEqual(seen, ["over the limit", "x", "back"]); // nobody else goes in beside the holder
  ended.resolve();
  await Promise.all([held, ...line]);
  assert.deepEqual(seen.slice(3), ["z", "y"]); // the urgent one first
});

test("test_a_queue_hands_items_out_in_order_and_an_event_wakes_every_waiter_and_both_can_be_aborted", async () => {
  const q = new Queue<number>();
  assert.equal(q.empty(), true);
  q.put(1);
  q.put(2);
  q.put(3);
  assert.equal(q.size, 3);
  assert.equal(q.empty(), false);
  assert.equal(await q.get(), 1);
  assert.equal(
    q.remove((x) => x === 3),
    3,
  ); // the first waiting item the test accepts
  assert.equal(
    q.remove((x) => x === 3),
    undefined,
  ); // none left that matches
  assert.equal(
    q.remove(() => false),
    undefined,
  );
  assert.equal(await q.get(), 2);
  const first = q.get();
  const second = q.get();
  q.put(3);
  q.put(4);
  assert.deepEqual([await first, await second], [3, 4]);
  assert.equal(q.size, 0);

  // an aborted get takes no item, before or during the wait, and the next put is kept
  const c = new AbortController();
  const p = q.get(c.signal);
  c.abort();
  await assert.rejects(p, isAbort);
  await assert.rejects(q.get(c.signal), isAbort);
  q.put(7);
  assert.equal(q.size, 1);
  assert.equal(await q.get(), 7);
  q.put(8);
  await assert.rejects(q.get(c.signal), isAbort); // an item is there, but the signal is already aborted
  assert.equal(q.size, 1);

  const e = new Latch();
  const a = e.wait();
  const b = e.wait();
  e.set();
  await Promise.all([a, b]);
  await e.wait(); // stays set
  e.set(); // twice is the same
  await assert.rejects(e.wait(c.signal), isAbort); // set, but the signal is already aborted
  const d = new AbortController();
  const waiting = new Latch().wait(d.signal);
  d.abort();
  await assert.rejects(waiting, isAbort);
});

test("test_spawn_runs_fn_with_a_signal_and_reports_done_with_its_value_or_its_failure", async () => {
  const h = spawn((signal) => sleep(10_000, signal));
  assert.equal(h.done, false);
  assert.equal(h.signal.aborted, false);
  h.abort();
  assert.equal(h.signal.aborted, true);
  await assert.rejects(h.promise, isAbort);
  assert.equal(h.done, true);

  const ok = spawn(async () => 5);
  assert.equal(await ok.promise, 5);
  assert.equal(ok.done, true);

  const failing = spawn(async () => {
    throw new Error("task failed");
  });
  await tick();
  assert.equal(failing.done, true); // nobody awaited it: it did not crash the process
  await assert.rejects(failing.promise, /task failed/);

  const sync = spawn(() => {
    throw new Error("thrown at once");
  });
  await assert.rejects(sync.promise, /thrown at once/);
});
