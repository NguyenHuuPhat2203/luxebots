import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ClaudeAuth, KEY_ENV } from "../src/auth.ts";
import { fakeCli } from "./fake_cli.ts";
import { tmpDir } from "./helpers.ts";

test("test_api_key_replaces_the_subscription_and_masks_host_credentials", async () => {
  const tmp = tmpDir();
  const cli = fakeCli();
  let status = 401; // what the key check is answered with
  const a = cli.auth(path.join(tmp, "claude"), {
    fetchFn: (async () => new Response("{}", { status })) as typeof fetch,
  });
  const shared = a.env; // what ClaudeBrain holds
  assert.ok(shared[KEY_ENV] === "" && shared.CLAUDE_CODE_OAUTH_TOKEN === ""); // host's blanked

  await assert.rejects(a.setApiKey("hello"), /not an Anthropic API key/);

  await assert.rejects(a.setApiKey("sk-ant-bad"), /HTTP 401/);
  assert.ok(shared[KEY_ENV] === "" && !existsSync(a.keyFile) && cli.calls().length === 0); // sub kept

  status = 200;
  await a.setApiKey("  sk-ant-good \n");
  assert.deepEqual(cli.calls(), [["auth", "logout"]]);
  assert.equal(shared[KEY_ENV], "sk-ant-good");
  assert.equal(new ClaudeAuth(path.join(tmp, "claude")).env[KEY_ENV], "sk-ant-good"); // survives restart

  assert.equal(await a.logout(), "API key removed");
  assert.equal(shared[KEY_ENV], "");
  assert.ok(!existsSync(a.keyFile));
});
