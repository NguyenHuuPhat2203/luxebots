import assert from "node:assert/strict";
import { test } from "node:test";
import type { Secrets } from "../src/core/secrets.ts";
import { authCommands } from "../src/server/commands/auth.ts";
import { Commands } from "../src/server/commands/index.ts";
import { secretCommands } from "../src/server/commands/secrets.ts";
import { secretRefusal } from "../src/server/commands/table.ts";
import { FakeAuth, tmpSecrets, WEB_OWNER_CALL } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

interface Terminal {
  readonly said: string[];
  run(line: string, admin?: boolean): Promise<string>;
}

function over(secrets: Secrets | null, fetchFn?: typeof fetch): Terminal {
  const said: string[] = [];
  const commands = new Commands(
    [secretCommands(secrets), authCommands(new FakeAuth(), secrets, fetchFn)],
    async (_chat: string, text: string): Promise<void> => void said.push(text),
  );
  return {
    said,
    run: async (line: string, admin: boolean = true): Promise<string> => {
      said.length = 0;
      await commands.run(line, {
        ...WEB_OWNER_CALL,
        admin,
        say: async (text: string): Promise<void> => void said.push(text),
      });
      return said.join("\n");
    },
  };
}

async function secretListsNamesSetsChecksAndDropsAndNeverSaysAValue(): Promise<void> {
  freshHome();
  const secrets = tmpSecrets();
  const terminal = over(secrets);
  assert.match(await terminal.run("/secret"), /^anthropic\.api_key: not set$/m);
  assert.equal(
    await terminal.run('/secret set inbox.mcp_headers {"A": "VALUE"}'),
    "inbox.mcp_headers kept",
  );
  assert.equal(secrets.get("inbox.mcp_headers"), '{"A": "VALUE"}');
  const listed = await terminal.run("/secret");
  assert.match(listed, /^inbox\.mcp_headers: set$/m);
  assert.ok(!listed.includes("VALUE"));
  assert.match(
    await terminal.run("/secret set inbox.mcp_headers not-json"),
    /failed: .*JSON object/,
  );
  assert.equal(
    secrets.get("inbox.mcp_headers"),
    '{"A": "VALUE"}',
    "a refused value changes nothing",
  );
  assert.match(
    await terminal.run("/secret set made.up x"),
    /failed: unknown secret made\.up; known:/,
  );
  assert.equal(await terminal.run("/secret drop inbox.mcp_headers"), "inbox.mcp_headers dropped");
  assert.equal(
    await terminal.run("/secret drop inbox.mcp_headers"),
    "inbox.mcp_headers was not set",
  );
  assert.match(await terminal.run("/secret set inbox.mcp_headers"), /^usage: \/secret/);
}

async function secretIsForTheAdminAndRefusedOutsideTheWeb(): Promise<void> {
  freshHome();
  const terminal = over(tmpSecrets());
  assert.equal(await terminal.run("/secret", false), "/secret is for this server's admin");
  for (const via of ["editor", "app"] as const) {
    assert.match(secretRefusal("/secret set google.api_key x", via) ?? "", /web UI/);
    assert.match(secretRefusal("/secret", via) ?? "", /web UI/);
  }
  assert.equal(secretRefusal("/secret set google.api_key x", "web"), null);
}

test("test_secret_lists_names_sets_checks_and_drops_for_the_admin_in_the_web_only_and_never_says_a_value", async () => {
  await secretListsNamesSetsChecksAndDropsAndNeverSaysAValue();
  await secretIsForTheAdminAndRefusedOutsideTheWeb();
});

async function aProviderKeyIsCheckedKeptAndDroppedByLogoutBackToItsSubscription(): Promise<void> {
  freshHome();
  const secrets = tmpSecrets();
  const seen: (string | undefined)[] = [];
  const answers = [401, 200];
  const fetchFn = (async (_url: string, init: RequestInit) => {
    seen.push((init.headers as Record<string, string>)["x-goog-api-key"]);
    return new Response("{}", { status: answers.shift() });
  }) as unknown as typeof fetch;
  const terminal = over(secrets, fetchFn);
  assert.match(await terminal.run("/status"), /^google: subscription \(the sign-in of `agy`\)$/m);
  assert.match(
    await terminal.run("/login google api-key AIza-bad"),
    /failed: Google rejected the key \(HTTP 401\)/,
  );
  assert.equal(secrets.get("google.api_key"), null);
  assert.ok(!terminal.said.join("\n").includes("AIza-bad"));
  assert.match(
    await terminal.run("/login google api-key AIza-good"),
    /^google: using your API key/,
  );
  assert.deepEqual(seen, ["AIza-bad", "AIza-good"]);
  assert.equal(secrets.get("google.api_key"), "AIza-good");
  assert.ok(secrets.list().find((r) => r.name === "google.api_key")?.verifiedAt);
  assert.match(await terminal.run("/status"), /^google: API key$/m);
  assert.equal(
    await terminal.run("/logout google"),
    "google: API key dropped; the subscription is used",
  );
  assert.match(await terminal.run("/logout google"), /^google: no API key was kept/);
  assert.match(await terminal.run("/login openai api-key nope"), /failed: not an OpenAI API key/);
  secrets.set("openai.api_key", "sk-x");
  assert.match(
    await terminal.run("/login openai subscription"),
    /^openai: using the subscription `codex`/,
  );
  assert.equal(
    secrets.get("openai.api_key"),
    null,
    "one at a time: the subscription drops the key",
  );
  assert.match(
    await terminal.run("/login gemini api-key x"),
    /^usage: \/login anthropic\|openai\|google/,
  );
}

async function secretOpenaiAndGoogleAreNotAvailableWithoutAStore(): Promise<void> {
  freshHome();
  const terminal = over(null);
  assert.equal(await terminal.run("/secret"), "/secret is not available in this app");
  assert.equal(
    await terminal.run("/login google api-key AIza-x"),
    "google is not available on this server",
  );
  assert.match(await terminal.run("/status"), /^openai: not on this server$/m);
}

test("test_a_provider_key_is_checked_kept_and_dropped_by_logout_and_openai_and_google_need_a_store", async () => {
  await aProviderKeyIsCheckedKeptAndDroppedByLogoutBackToItsSubscription();
  await secretOpenaiAndGoogleAreNotAvailableWithoutAStore();
});
