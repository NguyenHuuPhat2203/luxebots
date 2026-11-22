import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { Browser, BrowserError } from "../src/browser.ts";

test("test_a_failure_after_launch_closes_the_browser_and_raises_browser_error", async () => {
  const launch = chromium.launch;
  let closed = 0;
  const fake = {
    newContext: async () => {
      throw new Error("context broke\nsecond line");
    },
    close: async () => {
      closed += 1;
    },
  };
  chromium.launch = (async () => fake) as unknown as typeof chromium.launch;
  try {
    await assert.rejects(
      new Browser("http://127.0.0.1:1", "unused").start(),
      (e) => e instanceof BrowserError && /did not start: context broke$/.test(e.message),
    );
  } finally {
    chromium.launch = launch;
  }
  assert.equal(closed, 1);
});
