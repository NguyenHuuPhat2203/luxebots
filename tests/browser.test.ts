import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { Browser, BrowserError } from "../src/repo/browser.ts";
import { temporaryFolder } from "./support/helpers.ts";

async function site(folder: string): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = http.createServer((_request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(readFileSync(path.join(folder, "index.html")));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((ok) => server.close(() => ok()));
    },
  };
}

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

test("test_the_browser_acts_by_ref_says_what_changed_and_stays_on_the_app", async (context) => {
  const dir = temporaryFolder();
  const other = path.join(dir, "other");
  const app = path.join(dir, "app");
  mkdirSync(other);
  mkdirSync(app);
  writeFileSync(path.join(other, "index.html"), "<h1>luxebots</h1><button>Approve</button>");
  const elsewhere = await site(other);
  const origin = await site(app);
  try {
    writeFileSync(
      path.join(app, "index.html"),
      `<button id=b onclick="this.textContent='Saved'">Save</button>` +
        `<a href='${elsewhere.origin}/'>out</a><p id=p>idle</p>` +
        `<button onclick="fetch('${elsewhere.origin}/').then(() => p.textContent = 'leaked',` +
        ` () => p.textContent = 'stopped')">Call</button>`,
    );
    let browser: Browser;
    try {
      browser = await Browser.open(origin.origin, path.join(dir, "shots"), 5);
    } catch (error) {
      if (error instanceof BrowserError) return context.skip(error.message);
      throw error;
    }
    try {
      const use = Object.fromEntries(browser.tools().map((f) => [f.name, f.handler]));
      const ref = (label: string, tree: string): string =>
        tree.split(`"${label}" [ref=`)[1].split("]")[0];
      const page = await use.browser_open({ path: "/" });
      assert.ok(page.includes("data from the app under test") && page.includes('button "Save"'));
      assert.ok((await use.browser_open({ path: elsewhere.origin })).startsWith("error: a path"));

      let said = await use.browser_click({ ref: ref("Save", page) });
      assert.ok(
        said.replaceAll("  ", "").includes('+- button "Saved"') && !said.includes("Approve"),
      );
      assert.ok((await use.browser_click({ ref: "e999" })).includes("no element 'e999'"));

      const back = await use.browser_click({ ref: ref("out", page) });
      assert.ok(back.startsWith("refused: that leads outside the app under test"));
      assert.ok(
        !back.includes('button "Saved"') && back.includes('button "Save"'),
        "the app, reloaded",
      );
      assert.ok(
        (await use.browser_click({ ref: ref("Call", page) })).includes("no element"),
        "A reloaded page has new refs: one from the old tree is refused at once.",
      );

      said = await use.browser_click({ ref: ref("Call", back) });
      assert.ok(said.includes("stopped") && !said.includes("leaked"));
      assert.ok(!(await use.browser_wait({ text: "stopped" })).startsWith("error"));

      assert.equal(
        await use.browser_shot({ name: "../x" }),
        "error: name is lowercase-kebab-case, like bell-open",
      );
      assert.equal(await use.browser_shot({ name: "after-save" }), "saved after-save.png");
      assert.deepEqual(browser.shots, ["after-save.png"]);
      assert.ok(statSync(path.join(dir, "shots", "after-save.png")).size > 0);
      assert.ok(
        (await use.browser_press({ key: "Tab" })).startsWith("error: no browser actions left"),
      );
    } finally {
      await browser.stop();
    }
  } finally {
    await elsewhere.close();
    await origin.close();
  }
});
