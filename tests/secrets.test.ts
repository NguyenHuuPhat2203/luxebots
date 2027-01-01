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

test("test_a_secret_is_kept_in_the_documented_json_listed_without_its_value_and_dropped", () => {
  const { secrets, file, dir } = store();
  assert.equal(secrets.get(NAME), null);
  assert.equal(secrets.drop(NAME), false); // nothing to drop, no file made
  assert.ok(!existsSync(file));
  secrets.set(NAME, "tok-1", { verified: true });
  secrets.set("telegram.token", "tok-2");
  assert.equal(secrets.get(NAME), "tok-1");
  assert.equal(Secrets.in(dir).get(NAME), "tok-1"); // it is in the file
  const body = JSON.parse(readFileSync(file, "utf-8"));
  assert.equal(body.version, 1);
  assert.equal(body.secrets[NAME].value, "tok-1");
  assert.match(body.secrets[NAME].updated_at, /^\d{4}-\d\d-\d\dT/);
  assert.equal(body.secrets[NAME].verified_at, body.secrets[NAME].updated_at);
  assert.equal(body.secrets["telegram.token"].verified_at, null);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);

  // a value with spaces, newlines and diacritics is kept as it is
  secrets.set("github.token", " tok tiếng Việt\n2 ");
  assert.equal(Secrets.in(dir).get("github.token"), " tok tiếng Việt\n2 ");

  // list: every known name, scoped ones once they have a scope, never a value
  secrets.set(
    "routines.slack_webhook:proj:ab12",
    "https://hooks.slack.com/services/T/B/hook-value",
  );
  secrets.set(NAME, "tok-secret-value", { verified: true });
  const rows = secrets.list();
  const names = rows.map((r) => r.name);
  assert.ok(names.includes("anthropic.api_key") && names.includes("google.api_key"));
  assert.ok(names.includes("routines.slack_webhook:proj:ab12"));
  assert.ok(!names.includes("routines.slack_webhook")); // a scoped one is listed once it has a scope
  const row = rows.find((r) => r.name === NAME);
  assert.deepEqual([row?.set, row?.where], [true, "/discord token <token>"]);
  assert.equal(rows.find((r) => r.name === "anthropic.api_key")?.set, false);
  assert.ok(!JSON.stringify(rows).includes("tok-secret-value"));
  assert.ok(!JSON.stringify(rows).includes("hook-value"));

  assert.equal(secrets.drop("github.token"), true); // more drops that find something than none
  assert.equal(secrets.drop("telegram.token"), true);

  // a write leaves no temp file beside the store
  for (let i = 0; i < 5; i++) secrets.set(NAME, `tok-${i}`);
  assert.equal(secrets.drop(NAME), true);
  assert.equal(secrets.drop(NAME), false);
  assert.equal(secrets.get(NAME), null);
  assert.deepEqual(readdirSync(dir), ["secrets.json"]);
});

test("test_a_name_that_is_not_known_or_a_value_that_is_empty_is_refused_and_listeners_hear_each_change_once", () => {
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
  assert.throws(() => secrets.set("", "x"), SecretError);
  assert.ok(!existsSync(file));

  const told = heard(secrets);
  const named: (string | null)[] = [];
  secrets.on(NAME, (_n, v) => void named.push(v));
  const off = secrets.on("telegram.token", () => {
    throw new Error("a listener that is gone must not be called");
  });
  off(); // an unsubscribed listener hears no more
  secrets.set(NAME, "a");
  secrets.set("telegram.token", "t");
  secrets.set(NAME, "b");
  secrets.set(NAME, "b"); // unchanged: nothing to tell
  secrets.drop(NAME);
  secrets.drop(NAME); // already gone: nothing to tell
  assert.deepEqual(told, [
    [NAME, "a"],
    ["telegram.token", "t"],
    [NAME, "b"],
    [NAME, null],
  ]);
  assert.deepEqual(named, ["a", "b", null]);
});

test("test_an_edit_of_the_file_by_another_process_is_read_told_once_per_changed_name_and_kept_by_the_next_write", () => {
  const { secrets, file, dir } = store();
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

  // a write after an edit elsewhere keeps both
  editElsewhere(file, (s) => {
    s["gitlab.token"] = { value: "theirs" };
  });
  secrets.set("slack.app_token", "xapp-new"); // re-reads, then writes the merge
  const now = JSON.parse(readFileSync(file, "utf-8")).secrets;
  assert.deepEqual(
    Object.entries(now)
      .map(([n, e]) => [n, (e as { value: string }).value])
      .sort(),
    [
      [NAME, "keep"],
      ["github.token", "ghp_added"],
      ["gitlab.token", "theirs"],
      ["slack.app_token", "xapp-new"],
      ["telegram.token", "new"],
    ],
  );

  // a broken file is named and never overwritten
  const broken = path.join(tmpDir(), "secrets.json");
  writeFileSync(broken, "{ not json");
  assert.throws(
    () => Secrets.in(path.dirname(broken)),
    (e) => e instanceof SecretError && e.message.includes(broken),
  );
  assert.equal(readFileSync(broken, "utf-8"), "{ not json");
  assert.ok(existsSync(path.join(dir, "secrets.json")));
});

test("test_a_value_marked_unreadable_shows_so_until_set_and_put_runs_the_check_of_a_known_name_and_keeps_nothing_it_refuses", async () => {
  const { secrets } = store();
  secrets.markUnreadable("google.api_key");
  assert.equal(secrets.list().find((r) => r.name === "google.api_key")?.needs_reset, true);
  assert.equal(Secrets.in(path.dirname(secrets.file)).needsReset("google.api_key"), true);
  assert.equal(secrets.needsReset("anthropic.api_key"), false);
  secrets.set("google.api_key", "AIza-new");
  assert.equal(secrets.needsReset("google.api_key"), false);

  const answers = [401, 200];
  const calls: string[] = [];
  const fetchFn = (async (url: string) => {
    calls.push(String(url));
    return new Response("{}", { status: answers.shift() });
  }) as unknown as typeof fetch;
  secrets.drop("google.api_key");
  await assert.rejects(
    secrets.put("google.api_key", "AIza-bad", { fetchFn }),
    /Google rejected the key \(HTTP 401\)/,
  );
  assert.equal(secrets.get("google.api_key"), null);
  await secrets.put("google.api_key", "AIza-good", { fetchFn });
  assert.equal(secrets.get("google.api_key"), "AIza-good");
  assert.ok(secrets.list().find((r) => r.name === "google.api_key")?.verified_at);
  assert.equal(calls.length, 2);

  await assert.rejects(
    secrets.put("anthropic.api_key", "hello", { fetchFn }),
    /not an Anthropic API key/,
  );
  await secrets.put("anthropic.api_key", "sk-ant-x", { check: false }); // `--no-check`
  assert.equal(secrets.list().find((r) => r.name === "anthropic.api_key")?.verified_at, null);
  assert.equal(calls.length, 2);

  // the checks of a JSON secret and a Slack webhook are local
  await assert.rejects(secrets.put("inbox.mcp_headers", "Bearer x"), /JSON object/);
  await assert.rejects(secrets.put("inbox.mcp_headers", '{"a": 1}'), /all strings/);
  await secrets.put("inbox.mcp_headers", '{"Authorization": "Bearer x"}');
  await assert.rejects(
    secrets.put("inbox.slack_webhook", "https://example.com/x"),
    /Slack incoming webhook/,
  );
  await secrets.put("inbox.slack_webhook", "https://hooks.slack.com/services/T/B/x");
  assert.equal(calls.length, 2); // none of them went to the network

  // mobile.device_key is scoped and requires a canonical 32-byte base64url key
  const validKey = Buffer.alloc(32, 0x5a).toString("base64url");
  await assert.rejects(secrets.put("mobile.device_key", validKey), SecretError);
  await assert.rejects(secrets.put("mobile.device_key:dev1", "too-short"), /32-byte/);
  await assert.rejects(secrets.put("mobile.device_key:dev1", `${validKey}=`), /32-byte/);
  await assert.rejects(
    secrets.put("mobile.device_key:dev1", Buffer.alloc(32, 0xfb).toString("base64").slice(0, 43)),
    /32-byte/,
  );
  await secrets.put("mobile.device_key:dev1", validKey);
  assert.equal(secrets.get("mobile.device_key:dev1"), validKey);
  const mobileRow = secrets.list().find((r) => r.name === "mobile.device_key:dev1");
  assert.deepEqual(
    [mobileRow?.label, mobileRow?.where, mobileRow?.set],
    ["Mobile device E2E key:dev1", "/mobile pair", true],
  );
  assert.equal(calls.length, 2);
});
