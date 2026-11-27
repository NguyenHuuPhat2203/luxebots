import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { Browser, BrowserError } from "../src/repo/browser.ts";
import { tmpDir } from "./support/helpers.ts";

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
      Browser.open("http://127.0.0.1:1", "unused"),
      (e) => e instanceof BrowserError && /did not start: context broke$/.test(e.message),
    );
  } finally {
    chromium.launch = launch;
  }
  assert.equal(closed, 1);
});

test("test_the_page_diff_keeps_content_lines_that_look_like_markers", async (t) => {
  const server = createServer((_q, r) => {
    r.setHeader("content-type", "text/html; charset=utf-8");
    r.end(
      "<button onclick=\"p.textContent='++ x'\">Flip</button><p id=p>-- x</p>" +
        "<p>a</p><p>b</p><p>c</p><p>d</p><p>e</p><p>f</p>",
    );
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let browser: Browser | undefined;
  try {
    try {
      browser = await Browser.open(url, path.join(tmpDir(), "shots"), 5);
    } catch (e) {
      if (e instanceof BrowserError) return t.skip(e.message);
      throw e;
    }
    const use = Object.fromEntries(browser.tools().map((f) => [f.name, f.handler]));
    const page = await use.browser_open({ path: "/" });
    const ref = page.split('button "Flip" [ref=')[1].split("]")[0];
    const lines = (await use.browser_click({ ref })).split("\n");
    assert.ok(lines.some((l) => l.startsWith("-") && l.endsWith(`"-- x"`)));
    assert.ok(lines.some((l) => l.startsWith("+") && l.endsWith("++ x")));
  } finally {
    await browser?.stop().catch(() => {});
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
  }
});
