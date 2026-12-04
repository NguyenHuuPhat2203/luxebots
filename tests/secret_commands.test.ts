import assert from "node:assert/strict";
import { test } from "node:test";
import type { Secrets } from "../src/core/secrets.ts";
import { geminiCommands } from "../src/ui/commands/auth.ts";
import { Commands } from "../src/ui/commands/index.ts";
import { secretCommands } from "../src/ui/commands/secrets.ts";
import { secretRefusal } from "../src/ui/commands/table.ts";
import { tmpSecrets, WEB } from "./support/helpers.ts";

/** The commands over `secrets`, and what each line said. */
function over(secrets: Secrets | null, fetchFn?: typeof fetch) {
  const said: string[] = [];
  const commands = new Commands(
    [secretCommands(secrets), geminiCommands(secrets, fetchFn)],
    async (_chat, text) => void said.push(text),
  );
  return {
    said,
    run: async (line: string, admin = true) => {
      said.length = 0;
      await commands.run(line, { ...WEB, admin, say: async (t) => void said.push(t) });
      return said.join("\n");
    },
  };
}

test("test_secret_lists_names_sets_checks_and_drops_and_never_says_a_value", async () => {
  const secrets = tmpSecrets();
  const c = over(secrets);
  assert.match(await c.run("/secret"), /^anthropic\.api_key: not set$/m);
  assert.equal(
    await c.run('/secret set inbox.mcp_headers {"A": "VALUE"}'),
    "inbox.mcp_headers kept",
  );
  assert.equal(secrets.get("inbox.mcp_headers"), '{"A": "VALUE"}');
  const listed = await c.run("/secret");
  assert.match(listed, /^inbox\.mcp_headers: set$/m);
  assert.ok(!listed.includes("VALUE"));
  assert.match(await c.run("/secret set inbox.mcp_headers not-json"), /failed: .*JSON object/);
  assert.equal(secrets.get("inbox.mcp_headers"), '{"A": "VALUE"}'); // a refused value changes nothing
  assert.match(await c.run("/secret set made.up x"), /failed: unknown secret made\.up; known:/);
  assert.equal(await c.run("/secret drop inbox.mcp_headers"), "inbox.mcp_headers dropped");
  assert.equal(await c.run("/secret drop inbox.mcp_headers"), "inbox.mcp_headers was not set");
  assert.match(await c.run("/secret set inbox.mcp_headers"), /^usage: \/secret/);
});

test("test_secret_is_for_the_admin_and_refused_outside_the_web", async () => {
  const c = over(tmpSecrets());
  assert.equal(await c.run("/secret", false), "/secret is for this server's admin");
  for (const via of ["editor", "app"] as const) {
    assert.match(secretRefusal("/secret set gemini.api_key x", via) ?? "", /web UI/);
    assert.match(secretRefusal("/secret", via) ?? "", /web UI/);
  }
  assert.equal(secretRefusal("/secret set gemini.api_key x", "web"), null);
});

test("test_gemini_key_is_checked_with_google_kept_in_the_store_and_dropped_by_off", async () => {
  const secrets = tmpSecrets();
  const seen: (string | undefined)[] = [];
  const answers = [401, 200];
  const fetchFn = (async (_url: string, init: RequestInit) => {
    seen.push((init.headers as Record<string, string>)["x-goog-api-key"]);
    return new Response("{}", { status: answers.shift() });
  }) as unknown as typeof fetch;
  const c = over(secrets, fetchFn);
  assert.equal(await c.run("/gemini"), "gemini: no key (/gemini key <key>)");
  assert.match(await c.run("/gemini key AIza-bad"), /failed: Google rejected the key \(HTTP 401\)/);
  assert.equal(secrets.get("gemini.api_key"), null);
  assert.ok(!c.said.join("\n").includes("AIza-bad"));
  assert.match(await c.run("/gemini key AIza-good"), /^gemini: key kept/);
  assert.deepEqual(seen, ["AIza-bad", "AIza-good"]);
  assert.equal(secrets.get("gemini.api_key"), "AIza-good");
  assert.ok(secrets.list().find((r) => r.name === "gemini.api_key")?.verified_at);
  assert.equal(await c.run("/gemini"), "gemini: a key is kept");
  assert.equal(await c.run("/gemini off"), "gemini: key dropped");
  assert.equal(await c.run("/gemini off"), "gemini: no key was kept");
});

test("test_secret_and_gemini_are_not_available_without_a_store", async () => {
  const c = over(null);
  assert.equal(await c.run("/secret"), "/secret is not available in this app");
  assert.equal(await c.run("/gemini"), "/gemini is not available in this app");
});
