import assert from "node:assert/strict";
import { test } from "node:test";
import { abortable, Event, isAbort, Lock, Queue, sleep, spawn, timeout } from "../src/std/aio.ts";

const tick = () => new Promise<void>((r) => setImmediate(r));

test("test_isAbort_is_true_for_an_aborted_signals_default_reason_and_for_a_named_AbortError_false_otherwise", () => {
  const c = new AbortController();
  c.abort();
  assert.equal(isAbort(c.signal.reason), true);
  assert.equal(isAbort(new DOMException("x", "AbortError")), true);
  assert.equal(isAbort(Object.assign(new Error("x"), { name: "AbortError" })), true);
  assert.equal(isAbort(new Error("x")), false);
  assert.equal(isAbort(AbortSignal.timeout(1).reason), false);
  assert.equal(isAbort(null), false);
  assert.equal(isAbort("AbortError"), false);
});

test("test_isAbort_is_true_for_a_wait_aborted_with_a_custom_reason_the_error_is_still_an_AbortError", async () => {
  const c = new AbortController();
  const p = sleep(10_000, c.signal);
  c.abort(new Error("custom reason"));
  await assert.rejects(p, isAbort);
});

test("test_sleep_waits_then_resolves_and_rejects_with_an_abort_error_when_its_signal_aborts", async () => {
  await sleep(5);
  const c = new AbortController();
  const p = sleep(10_000, c.signal);
  c.abort();
  await assert.rejects(p, isAbort);
  await assert.rejects(sleep(10_000, c.signal), isAbort);
});

test("test_abortable_passes_the_value_through_and_rejects_with_an_abort_error_once_the_signal_aborts", async () => {
  assert.equal(await abortable(Promise.resolve(3)), 3);
  assert.equal(await abortable(Promise.resolve(4), new AbortController().signal), 4);
  const c = new AbortController();
  const never = new Promise<number>(() => {});
  const p = abortable(never, c.signal);
  c.abort();
  await assert.rejects(p, isAbort);
  await assert.rejects(abortable(never, c.signal), isAbort);
  await assert.rejects(abortable(Promise.reject(new Error("boom"))), /boom/);
});

test("test_timeout_returns_the_value_in_time_and_throws_a_TimeoutError_past_the_limit", async () => {
  assert.equal(await timeout(Promise.resolve("ok"), 1000), "ok");
  await assert.rejects(timeout(new Promise(() => {}), 10), { name: "TimeoutError" });
  await assert.rejects(timeout(Promise.reject(new Error("boom")), 1000), /boom/);
});

test("test_a_Lock_lets_one_holder_in_at_a_time_in_arrival_order", async () => {
  const lock = new Lock();
  const order: string[] = [];
  const run = (name: string) =>
    lock.run(async () => {
      order.push(`${name}:in`);
      await sleep(5);
      order.push(`${name}:out`);
    });
  const all = Promise.all([run("a"), run("b"), run("c")]);
  await tick();
  await all;
  assert.deepEqual(order, ["a:in", "a:out", "b:in", "b:out", "c:in", "c:out"]);
});

test("test_a_Lock_is_released_when_its_function_throws", async () => {
  const lock = new Lock();
  await assert.rejects(
    lock.run(async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.equal(await lock.run(async () => 1), 1);
});

test("test_a_Queue_hands_items_out_in_order_and_get_waits_for_a_later_put", async () => {
  const q = new Queue<number>();
  assert.equal(q.empty(), true);
  q.put(1);
  q.put(2);
  assert.equal(q.size, 2);
  assert.equal(q.empty(), false);
  assert.equal(await q.get(), 1);
  assert.equal(await q.get(), 2);
  const first = q.get();
  const second = q.get();
  q.put(3);
  q.put(4);
  assert.deepEqual([await first, await second], [3, 4]);
  assert.equal(q.size, 0);
});

test("test_a_Queue_get_that_is_aborted_throws_an_abort_error_and_takes_no_item", async () => {
  const q = new Queue<number>();
  const c = new AbortController();
  const p = q.get(c.signal);
  c.abort();
  await assert.rejects(p, isAbort);
  await assert.rejects(q.get(c.signal), isAbort);
  q.put(7);
  assert.equal(q.size, 1);
  assert.equal(await q.get(), 7);
});

test("test_an_Event_wakes_every_waiter_on_set_stays_set_and_wait_can_be_aborted", async () => {
  const e = new Event();
  const a = e.wait();
  const b = e.wait();
  e.set();
  await Promise.all([a, b]);
  await e.wait();
  const c = new AbortController();
  const p = new Event().wait(c.signal);
  c.abort();
  await assert.rejects(p, isAbort);
});

test("test_spawn_runs_fn_with_a_signal_abort_makes_a_fn_that_honours_it_reject_with_an_abort_error", async () => {
  const h = spawn((signal) => sleep(10_000, signal));
  assert.equal(h.done, false);
  assert.equal(h.signal.aborted, false);
  h.abort();
  assert.equal(h.signal.aborted, true);
  await assert.rejects(h.promise, isAbort);
  assert.equal(h.done, true);
});

test("test_spawn_resolves_with_fns_value_and_reports_done", async () => {
  const h = spawn(async () => 5);
  assert.equal(await h.promise, 5);
  assert.equal(h.done, true);
});
