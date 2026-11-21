import assert from "node:assert/strict";
import { test } from "node:test";
import { abortable, Event, isAbort, Lock, Queue, sleep, spawn, timeout } from "../src/aio.ts";

const tick = () => new Promise<void>((r) => setImmediate(r));

test("isAbort is true for an aborted signal's default reason and for a named AbortError, false otherwise", () => {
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

test("isAbort is true for a wait aborted with a custom reason (the error is still an AbortError)", async () => {
  const c = new AbortController();
  const p = sleep(10_000, c.signal);
  c.abort(new Error("custom reason"));
  await assert.rejects(p, isAbort);
});

test("sleep waits then resolves, and rejects with an abort error when its signal aborts", async () => {
  await sleep(5);
  const c = new AbortController();
  const p = sleep(10_000, c.signal);
  c.abort();
  await assert.rejects(p, isAbort);
  await assert.rejects(sleep(10_000, c.signal), isAbort);
});

test("abortable passes the value through and rejects with an abort error once the signal aborts", async () => {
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

test("timeout returns the value in time and throws a TimeoutError past the limit", async () => {
  assert.equal(await timeout(Promise.resolve("ok"), 1000), "ok");
  await assert.rejects(timeout(new Promise(() => {}), 10), { name: "TimeoutError" });
  await assert.rejects(timeout(Promise.reject(new Error("boom")), 1000), /boom/);
});

test("a Lock lets one holder in at a time, in arrival order", async () => {
  const lock = new Lock();
  const order: string[] = [];
  assert.equal(lock.locked, false);
  const run = (name: string) =>
    lock.run(async () => {
      order.push(`${name}:in`);
      await sleep(5);
      order.push(`${name}:out`);
    });
  const all = Promise.all([run("a"), run("b"), run("c")]);
  await tick();
  assert.equal(lock.locked, true);
  await all;
  assert.deepEqual(order, ["a:in", "a:out", "b:in", "b:out", "c:in", "c:out"]);
  assert.equal(lock.locked, false);
});

test("a Lock is released when its function throws", async () => {
  const lock = new Lock();
  await assert.rejects(
    lock.run(async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.equal(lock.locked, false);
  assert.equal(await lock.run(async () => 1), 1);
});

test("a Queue hands items out in order, and get waits for a later put", async () => {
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

test("a Queue get that is aborted throws an abort error and takes no item", async () => {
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

test("an Event wakes every waiter on set, stays set until cleared, and wait can be aborted", async () => {
  const e = new Event();
  assert.equal(e.isSet(), false);
  const a = e.wait();
  const b = e.wait();
  e.set();
  await Promise.all([a, b]);
  assert.equal(e.isSet(), true);
  await e.wait();
  e.clear();
  assert.equal(e.isSet(), false);
  const c = new AbortController();
  const p = e.wait(c.signal);
  c.abort();
  await assert.rejects(p, isAbort);
});

test("spawn runs fn with a signal; abort makes a fn that honours it reject with an abort error", async () => {
  const h = spawn((signal) => sleep(10_000, signal));
  assert.equal(h.done, false);
  assert.equal(h.signal.aborted, false);
  h.abort();
  assert.equal(h.signal.aborted, true);
  await assert.rejects(h.promise, isAbort);
  assert.equal(h.done, true);
});

test("spawn resolves with fn's value and reports done", async () => {
  const h = spawn(async () => 5);
  assert.equal(await h.promise, 5);
  assert.equal(h.done, true);
});
