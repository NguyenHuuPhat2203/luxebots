import assert from "node:assert/strict";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { SecretError, Secrets } from "../src/core/secrets.ts";
import { tmpDir } from "./support/helpers.ts";

const NAME = "discord.token";

function store(): { secrets: Secrets; file: string; dir: string } {
  const dir = tmpDir();
  const secrets = Secrets.in(dir);
  return { secrets, file: secrets.file, dir };
}

/** What `on("*")` is told, in order. */
function heard(secrets: Secrets): [string, string | null][] {
  const told: [string, string | null][] = [];
  secrets.on("*", (name, value) => void told.push([name, value]));
  return told;
}

test("test_a_secret_is_kept_read_back_and_dropped", () => {
  const { secrets } = store();
  assert.equal(secrets.get(NAME), null);
  secrets.set(NAME, "tok-1");
  assert.equal(secrets.get(NAME), "tok-1");
  assert.equal(Secrets.in(path.dirname(secrets.file)).get(NAME), "tok-1"); // it is in the file
  assert.equal(secrets.drop(NAME), true);
  assert.equal(secrets.drop(NAME), false);
  assert.equal(secrets.get(NAME), null);
});

test("test_the_file_is_the_documented_json_and_a_verified_set_says_so", () => {
  const { secrets, file } = store();
  secrets.set(NAME, "tok-1", { verified: true });
  secrets.set("telegram.token", "tok-2");
  const body = JSON.parse(readFileSync(file, "utf-8"));
  assert.equal(body.version, 1);
  assert.equal(body.secrets[NAME].value, "tok-1");
  assert.match(body.secrets[NAME].updated_at, /^\d{4}-\d\d-\d\dT/);
  assert.equal(body.secrets[NAME].verified_at, body.secrets[NAME].updated_at);
  assert.equal(body.secrets["telegram.token"].verified_at, null);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("test_list_names_every_known_secret_and_never_holds_a_value", () => {
  const { secrets } = store();
  secrets.set(NAME, "tok-secret-value", { verified: true });
  secrets.set(
    "routines.slack_webhook:proj:ab12",
    "https://hooks.slack.com/services/T/B/hook-value",
  );
  const rows = secrets.list();
  const names = rows.map((r) => r.name);
  assert.ok(names.includes("anthropic.api_key") && names.includes("gemini.api_key"));
  assert.ok(names.includes("routines.slack_webhook:proj:ab12"));
  assert.ok(!names.includes("routines.slack_webhook")); // a scoped one is listed once it has a scope
  const row = rows.find((r) => r.name === NAME);
  assert.deepEqual([row?.set, row?.where], [true, "/discord token <token>"]);
  assert.equal(rows.find((r) => r.name === "anthropic.api_key")?.set, false);
  assert.ok(!JSON.stringify(rows).includes("tok-secret-value"));
  assert.ok(!JSON.stringify(rows).includes("hook-value"));
});

test("test_a_write_leaves_no_temp_file_beside_the_store", () => {
  const { secrets, dir } = store();
  for (let i = 0; i < 5; i++) secrets.set(NAME, `tok-${i}`);
  secrets.drop(NAME);
  assert.deepEqual(readdirSync(dir), ["secrets.json"]);
});

test("test_a_name_that_is_not_known_or_a_value_that_is_empty_is_refused", () => {
  const { secrets, file } = store();
  assert.throws(
    () => secrets.set("made.up", "x"),
    /unknown secret made\.up; known: anthropic\.api_key/,
  );
  assert.throws(
    () => secrets.set("routines.slack_webhook", "https://hooks.slack.com/services/x"),
    SecretError,
  );
  assert.throws(() => secrets.set(`${NAME}:scope`, "x"), SecretError);
  assert.throws(() => secrets.set(NAME, ""), /empty value/);
  assert.ok(!existsSync(file));
});

test("test_set_tells_its_listeners_at_once_and_drop_tells_null", () => {
  const { secrets } = store();
  const told = heard(secrets);
  const named: (string | null)[] = [];
  secrets.on(NAME, (_n, v) => void named.push(v));
  secrets.set(NAME, "a");
  secrets.set("telegram.token", "t");
  secrets.set(NAME, "b");
  secrets.set(NAME, "b"); // unchanged: nothing to tell
  secrets.drop(NAME);
  assert.deepEqual(told, [
    [NAME, "a"],
    ["telegram.token", "t"],
    [NAME, "b"],
    [NAME, null],
  ]);
  assert.deepEqual(named, ["a", "b", null]);
});

test("test_an_unsubscribed_listener_hears_no_more", () => {
  const { secrets } = store();
  const told: (string | null)[] = [];
  const off = secrets.on(NAME, (_n, v) => void told.push(v));
  secrets.set(NAME, "a");
  off();
  secrets.set(NAME, "b");
  assert.deepEqual(told, ["a"]);
});

/** Another process wrote the file: the contents change and the mtime moves on, as a real write moves it. */
function editElsewhere(
  file: string,
  edit: (secrets: Record<string, { value: string }>) => void,
): void {
  const body = JSON.parse(readFileSync(file, "utf-8"));
  edit(body.secrets);
  writeFileSync(file, JSON.stringify(body));
  const later = new Date(Date.now() + 5000);
  utimesSync(file, later, later);
}

test("test_an_edit_of_the_file_is_read_by_get_and_told_once_per_changed_name_by_refresh", () => {
  const { secrets, file } = store();
  secrets.set(NAME, "keep");
  secrets.set("telegram.token", "old");
  secrets.set("slack.bot_token", "xoxb-gone");
  const told = heard(secrets);

  editElsewhere(file, (s) => {
    s["telegram.token"].value = "new"; // changed
    delete s["slack.bot_token"]; // dropped
    s["github.token"] = { value: "ghp_added" }; // added
  });
  assert.equal(secrets.get("telegram.token"), "new"); // the cache is dropped when the file changed
  assert.equal(told.length, 0); // nobody was told yet: `refresh` is what tells

  secrets.refresh();
  secrets.refresh(); // nothing changed since: nothing to tell
  assert.deepEqual(told.map(([n]) => n).sort(), [
    "github.token",
    "slack.bot_token",
    "telegram.token",
  ]);
  assert.deepEqual(
    told.find(([n]) => n === "slack.bot_token"),
    ["slack.bot_token", null],
  );
  assert.deepEqual(
    told.find(([n]) => n === "telegram.token"),
    ["telegram.token", "new"],
  );
});

test("test_a_write_after_an_edit_elsewhere_keeps_both", () => {
  const { secrets, file } = store();
  secrets.set(NAME, "mine");
  editElsewhere(file, (s) => {
    s["telegram.token"] = { value: "theirs" };
  });
  secrets.set("slack.app_token", "xapp-new"); // re-reads, then writes the merge
  const now = JSON.parse(readFileSync(file, "utf-8")).secrets;
  assert.deepEqual(
    Object.entries(now)
      .map(([n, e]) => [n, (e as { value: string }).value])
      .sort(),
    [
      [NAME, "mine"],
      ["slack.app_token", "xapp-new"],
      ["telegram.token", "theirs"],
    ],
  );
});

test("test_a_broken_file_is_named_and_never_overwritten", () => {
  const { dir } = store();
  const file = path.join(dir, "secrets.json");
  writeFileSync(file, "{ not json");
  assert.throws(
    () => Secrets.in(dir),
    (e) => e instanceof SecretError && e.message.includes(file),
  );
  assert.equal(readFileSync(file, "utf-8"), "{ not json");
});

test("test_a_value_marked_unreadable_shows_so_until_it_is_set", () => {
  const { secrets } = store();
  secrets.markUnreadable("gemini.api_key");
  assert.equal(secrets.list().find((r) => r.name === "gemini.api_key")?.needs_reset, true);
  assert.equal(Secrets.in(path.dirname(secrets.file)).needsReset("gemini.api_key"), true);
  secrets.set("gemini.api_key", "AIza-new");
  assert.equal(secrets.needsReset("gemini.api_key"), false);
});

test("test_put_runs_the_check_of_a_known_name_and_keeps_nothing_it_refuses", async () => {
  const { secrets } = store();
  const answers = [401, 200];
  const calls: string[] = [];
  const fetchFn = (async (url: string) => {
    calls.push(String(url));
    return new Response("{}", { status: answers.shift() });
  }) as unknown as typeof fetch;
  await assert.rejects(
    secrets.put("gemini.api_key", "AIza-bad", { fetchFn }),
    /Google rejected the key \(HTTP 401\)/,
  );
  assert.equal(secrets.get("gemini.api_key"), null);
  await secrets.put("gemini.api_key", "AIza-good", { fetchFn });
  assert.equal(secrets.get("gemini.api_key"), "AIza-good");
  assert.ok(secrets.list().find((r) => r.name === "gemini.api_key")?.verified_at);
  assert.equal(calls.length, 2);

  await assert.rejects(
    secrets.put("anthropic.api_key", "hello", { fetchFn }),
    /not an Anthropic API key/,
  );
  await secrets.put("anthropic.api_key", "sk-ant-x", { check: false }); // `--no-check`
  assert.equal(secrets.list().find((r) => r.name === "anthropic.api_key")?.verified_at, null);
  assert.equal(calls.length, 2);
});

test("test_the_checks_of_a_json_secret_and_a_slack_webhook_are_local", async () => {
  const { secrets } = store();
  await assert.rejects(secrets.put("inbox.mcp_headers", "Bearer x"), /JSON object/);
  await assert.rejects(secrets.put("inbox.mcp_headers", '{"a": 1}'), /all strings/);
  await secrets.put("inbox.mcp_headers", '{"Authorization": "Bearer x"}');
  await assert.rejects(
    secrets.put("inbox.slack_webhook", "https://example.com/x"),
    /Slack incoming webhook/,
  );
});
