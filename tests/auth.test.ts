import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ClaudeAuth, KEY_ENV } from "../src/auth.ts";
import { tmpDir } from "./helpers.ts";

test("test_api_key_replaces_the_subscription_and_masks_host_credentials", async () => {
  const tmp = tmpDir();
  const a = new ClaudeAuth(path.join(tmp, "claude"));
  const shared = a.env; // what ClaudeBrain holds
  assert.ok(shared[KEY_ENV] === "" && shared.CLAUDE_CODE_OAUTH_TOKEN === ""); // host's blanked
  const cli: string[][] = [];
  // monkeypatch.setattr(a, "_run", run): the one seam that would spawn the binary
  (a as unknown as { run: (...args: string[]) => Promise<{ code: number; output: string }> }).run =
    async (...args) => {
      cli.push(args);
      return { code: 0, output: "" };
    };

  await assert.rejects(a.setApiKey("hello"), /not an Anthropic API key/);

  // monkeypatch.setattr(auth, "_check_key", ...): the HTTP call is the global fetch
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response("", { status: 401 })) as typeof fetch;
    await assert.rejects(a.setApiKey("sk-ant-bad"), /HTTP 401/);
    assert.ok(shared[KEY_ENV] === "" && !existsSync(a.keyFile) && cli.length === 0); // sub kept

    globalThis.fetch = (async () => new Response("{}", { status: 200 })) as typeof fetch;
    await a.setApiKey("  sk-ant-good \n");
    assert.deepEqual(cli, [["auth", "logout"]]);
    assert.equal(shared[KEY_ENV], "sk-ant-good");
    assert.equal(new ClaudeAuth(path.join(tmp, "claude")).env[KEY_ENV], "sk-ant-good"); // survives restart

    assert.equal(await a.logout(), "API key removed");
    assert.equal(shared[KEY_ENV], "");
    assert.ok(!existsSync(a.keyFile));
  } finally {
    globalThis.fetch = realFetch;
  }
});
