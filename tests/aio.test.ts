import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isAbort,
  Latch,
  Lock,
  Queue,
  Slots,
  sleep,
  startTask,
  untilAborted,
  withTimeout,
} from "../src/std/aio.ts";

const tick = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));

test("test_waits_pass_their_value_and_end_with_an_abort_error_when_their_signal_aborts", async () => {
  const controller = new AbortController();
  controller.abort();
  assert.equal(isAbort(controller.signal.reason), true);
  assert.equal(isAbort(new DOMException("x", "AbortError")), true);
  assert.equal(isAbort(Object.assign(new Error("x"), { name: "AbortError" })), true);
  assert.equal(isAbort(Object.assign(new Error("x"), { code: "ABORT_ERR" })), true);
  assert.equal(isAbort(new Error("x")), false);
  assert.equal(isAbort(AbortSignal.timeout(1).reason), false);
  for (const not of [null, undefined, "AbortError", 0, {}, { name: "Other" }]) {
    assert.equal(isAbort(not), false, JSON.stringify(not));
  }

  await sleep(5);
  const during = new AbortController();
  const pending = sleep(10_000, during.signal);
  during.abort();
  await assert.rejects(pending, isAbort);
  await assert.rejects(sleep(10_000, during.signal), isAbort);
  const custom = new AbortController();
  const customPending = sleep(10_000, custom.signal);
  custom.abort(new Error("custom reason"));
  await assert.rejects(
    customPending,
    (error) => isAbort(error) && (error as Error).cause instanceof Error,
  );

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
  const run = (name: string, signal?: AbortSignal): Promise<void> =>
    lock.run(async () => {
      order.push(`${name}:in`);
      await sleep(5);
      order.push(`${name}:out`);
    }, signal);
  const gone = new AbortController();
  const all = Promise.all([run("a"), run("b", gone.signal), run("c")]);
  await tick();
  gone.abort();
  await assert.rejects(all, isAbort);
  await sleep(30);
  assert.deepEqual(order, ["a:in", "a:out", "c:in", "c:out"]);

  await assert.rejects(
    lock.run(async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.equal(await lock.run(async () => 1), 1);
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
  const run = (name: string, signal?: AbortSignal): Promise<unknown> =>
    slots.run(
      () => {
        order.push(name);
        return new Promise<void>((r) => ends.set(name, r));
      },
      { signal, beforeWait: async (n: number) => void told.push(n) },
    );
  const end = async (name: string): Promise<void> => {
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
  gone.abort();
  await dropped;
  await end("a");
  assert.deepEqual(order, ["a", "b", "d"]);

  limit = 1;
  all.push(run("f"));
  await tick();
  await end("b");
  assert.deepEqual(order, ["a", "b", "d"]);
  await end("d");
  assert.deepEqual(order, ["a", "b", "d", "e"]);

  limit = 3;
  all.push(run("g"));
  await tick();
  assert.deepEqual(order.slice(4).sort(), ["f", "g"]);
  for (const name of ["e", "f", "g"]) await end(name);
  await Promise.allSettled(all);

  limit = 1;
  const boom = async (): Promise<never> => {
    throw new Error("boom");
  };
  await assert.rejects(slots.run(boom), /boom/);
  assert.equal(await slots.run(async () => 1), 1);

  const ended = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  const seen: string[] = [];
  const held = slots.hold(async () => {
    await slots.hold(async () => void seen.push("over the limit"));
    await slots.lendPlaceWhile(() => answered.promise);
    seen.push("back");
    await ended.promise;
  });
  let rush = false;
  const line = ["x", "y", "z"].map((name) =>
    slots.run(
      async () => {
        seen.push(name);
        if (name === "x") {
          answered.resolve();
          rush = true;
        }
        await tick();
      },
      { isUrgent: () => rush && name === "z" },
    ),
  );
  await line[0];
  await tick();
  assert.deepEqual(seen, ["over the limit", "x", "back"]);
  ended.resolve();
  await Promise.all([held, ...line]);
  assert.deepEqual(seen.slice(3), ["z", "y"]);
});

test("test_a_queue_hands_items_out_in_order_and_an_event_wakes_every_waiter_and_both_can_be_aborted", async () => {
  const queue = new Queue<number>();
  assert.equal(queue.empty(), true);
  queue.put(1);
  queue.put(2);
  queue.put(3);
  assert.equal(queue.size, 3);
  assert.equal(queue.empty(), false);
  assert.equal(await queue.get(), 1);
  assert.equal(
    queue.remove((x) => x === 3),
    3,
  );
  assert.equal(
    queue.remove((x) => x === 3),
    undefined,
  );
  assert.equal(
    queue.remove(() => false),
    undefined,
  );
  assert.equal(await queue.get(), 2);
  const first = queue.get();
  const second = queue.get();
  queue.put(3);
  queue.put(4);
  assert.deepEqual([await first, await second], [3, 4]);
  assert.equal(queue.size, 0);

  const controller = new AbortController();
  const pending = queue.get(controller.signal);
  controller.abort();
  await assert.rejects(pending, isAbort);
  await assert.rejects(queue.get(controller.signal), isAbort);
  queue.put(7);
  assert.equal(queue.size, 1);
  assert.equal(await queue.get(), 7);
  queue.put(8);
  await assert.rejects(queue.get(controller.signal), isAbort);
  assert.equal(queue.size, 1);

  const latch = new Latch();
  const firstWait = latch.wait();
  const secondWait = latch.wait();
  latch.set();
  await Promise.all([firstWait, secondWait]);
  await latch.wait();
  latch.set();
  await assert.rejects(latch.wait(controller.signal), isAbort);
  const unset = new AbortController();
  const waiting = new Latch().wait(unset.signal);
  unset.abort();
  await assert.rejects(waiting, isAbort);
});

test("test_spawn_runs_fn_with_a_signal_and_reports_done_with_its_value_or_its_failure", async () => {
  const handle = startTask((signal) => sleep(10_000, signal));
  assert.equal(handle.done, false);
  assert.equal(handle.signal.aborted, false);
  handle.abort();
  assert.equal(handle.signal.aborted, true);
  await assert.rejects(handle.promise, isAbort);
  assert.equal(handle.done, true);

  const ok = startTask(async () => 5);
  assert.equal(await ok.promise, 5);
  assert.equal(ok.done, true);

  const failing = startTask(async () => {
    throw new Error("task failed");
  });
  await tick();
  assert.equal(failing.done, true);
  await assert.rejects(failing.promise, /task failed/);

  const sync = startTask(() => {
    throw new Error("thrown at once");
  });
  await assert.rejects(sync.promise, /thrown at once/);
});

test("test_a_bounded_queue_says_when_more_waits_than_it_may", () => {
  const queue = new Queue<number>();
  let overflows = 0;
  queue.boundTo(2, () => {
    overflows += 1;
  });
  queue.put(1);
  queue.put(2);
  assert.equal(overflows, 0);
  queue.put(3);
  assert.equal(overflows, 1);
});
