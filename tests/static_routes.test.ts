import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { router } from "../src/server/http.ts";
import { staticRoutes } from "../src/server/routes/static.ts";
import { temporaryFolder } from "./support/helpers.ts";

const LATER_S: number = 60;

test("test_the_built_page_is_kept_until_its_file_changes_and_only_its_hashed_assets_are_cached_by_the_browser", async () => {
  const folder = temporaryFolder();
  const page = path.join(folder, "index.html");
  mkdirSync(path.join(folder, "assets"));
  writeFileSync(page, "first");
  writeFileSync(path.join(folder, "assets", "app-1a2b.js"), "script");
  const server = createServer(router(staticRoutes(folder)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const index = await fetch(`${url}/`);
    assert.equal(await index.text(), "first");
    assert.equal(index.headers.get("cache-control"), "no-cache");
    assert.match(index.headers.get("content-type") ?? "", /^text\/html/);

    const asset = await fetch(`${url}/assets/app-1a2b.js`);
    assert.equal(await asset.text(), "script");
    assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal((await fetch(`${url}/assets/none.js`)).status, 404);
    assert.equal((await fetch(`${url}/assets`)).status, 404);

    writeFileSync(page, "second");
    const later = Date.now() / 1000 + LATER_S;
    utimesSync(page, later, later);
    assert.equal(await (await fetch(`${url}/`)).text(), "second", "a rebuilt page is read again");
  } finally {
    server.close();
  }
});
