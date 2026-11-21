import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { SameOrigin } from "../src/ui/server.ts";

test("test_a_write_from_another_sites_page_is_refused", async () => {
  // Any tab of the user's browser can reach a server on this machine: a write must come
  // from the server's own page, or from something that is not a browser page at all.
  const app = createServer(
    SameOrigin((_, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("done");
    }),
  );
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  const host = `127.0.0.1:${(app.address() as AddressInfo).port}`;
  try {
    const send = async (method: string, headers: Record<string, string> = {}) =>
      (
        await fetch(`http://${host}/api/lobby`, {
          method,
          body: method === "POST" ? "{}" : undefined,
          headers,
        })
      ).status;
    assert.equal(await send("POST", { origin: "https://evil.example" }), 403);
    assert.equal(await send("POST", { origin: "null" }), 403); // a sandboxed frame, a local file
    assert.equal(await send("POST", { origin: `http://${host}` }), 200); // the web UI itself
    assert.equal(await send("POST"), 200); // an editor, a script
    assert.equal(await send("GET", { origin: "https://evil.example" }), 200);
  } finally {
    app.closeAllConnections();
    await new Promise((resolve) => app.close(resolve));
  }
});
