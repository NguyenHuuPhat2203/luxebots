import assert from "node:assert/strict";
import { test } from "node:test";
import { startPollLoop } from "../../ui/src/poll_loop.ts";

const PERIOD_MS = 100;

const settle = async (): Promise<void> => {
  await new Promise<void>((resolve) => setImmediate(resolve));
};

test("test_a_poll_waits_for_the_last_reply_skips_a_hidden_page_and_ends_when_stopped", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const tick = async (): Promise<void> => {
    context.mock.timers.tick(PERIOD_MS);
    await settle();
  };
  let asked = 0;
  let isHidden = false;
  let answer = (): void => {};
  const stop = startPollLoop({
    task: () => {
      asked++;
      return new Promise<void>((resolve) => {
        answer = resolve;
      });
    },
    periodMs: PERIOD_MS,
    isHidden: () => isHidden,
  });
  await tick();
  assert.equal(asked, 1, "asked after one period");
  await tick();
  assert.equal(asked, 1, "no second ask while the first is unanswered");
  answer();
  await settle();
  isHidden = true;
  await tick();
  assert.equal(asked, 1, "a hidden page asks nothing");
  isHidden = false;
  await tick();
  assert.equal(asked, 2, "shown again, it asks");
  stop();
  answer();
  await settle();
  await tick();
  assert.equal(asked, 2, "stopped");
});
