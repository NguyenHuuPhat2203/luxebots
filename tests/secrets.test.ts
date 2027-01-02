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
import { temporaryFolder } from "./support/helpers.ts";

const NAME = "discord.token";

function store(): { secrets: Secrets; file: string; dir: string } {
  const dir = temporaryFolder();
  const secrets = Secrets.inHome(dir);
  return { secrets, file: secrets.file, dir };
}

function heard(secrets: Secrets): [string, string | null][] {
  const told: [string, string | null][] = [];
  secrets.onChange("*", (name, value) => void told.push([name, value]));
  return told;
}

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
  assert.equal(secrets.drop(NAME), false);
  assert.ok(!existsSync(file));
  secrets.set(NAME, "tok-1", { verified: true });
  secrets.set("telegram.token", "tok-2");
  assert.equal(secrets.get(NAME), "tok-1");
  assert.equal(Secrets.inHome(dir).get(NAME), "tok-1");
  const body = JSON.parse(readFileSync(file, "utf-8"));
  assert.equal(body.version, 1);
  assert.equal(body.secrets[NAME].value, "tok-1");
  assert.match(body.secrets[NAME].updatedAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(body.secrets[NAME].verifiedAt, body.secrets[NAME].updatedAt);
  assert.equal(body.secrets["telegram.token"].verifiedAt, null);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);

  secrets.set("github.token", " tok tiếng Việt\n2 ");
  assert.equal(Secrets.inHome(dir).get("github.token"), " tok tiếng Việt\n2 ");

  secrets.set(
    "routines.slack_webhook:proj:ab12",
    "https://hooks.slack.com/services/T/B/hook-value",
  );
  secrets.set(NAME, "tok-secret-value", { verified: true });
  const rows = secrets.list();
  const names = rows.map((row) => row.name);
  assert.ok(names.includes("anthropic.api_key") && names.includes("google.api_key"));
  assert.ok(names.includes("routines.slack_webhook:proj:ab12"));
  assert.ok(!names.includes("routines.slack_webhook"));
  const row = rows.find((listed) => listed.name === NAME);
  assert.deepEqual([row?.set, row?.where], [true, "/discord token <token>"]);
  assert.equal(rows.find((listed) => listed.name === "anthropic.api_key")?.set, false);
  assert.ok(!JSON.stringify(rows).includes("tok-secret-value"));
  assert.ok(!JSON.stringify(rows).includes("hook-value"));

  assert.equal(secrets.drop("github.token"), true);
  assert.equal(secrets.drop("telegram.token"), true);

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
  secrets.onChange(NAME, (_name, value) => void named.push(value));
  const off = secrets.onChange("telegram.token", () => {
    throw new Error("a listener that is gone must not be called");
  });
  off();
  secrets.set(NAME, "a");
  secrets.set("telegram.token", "t");
  secrets.set(NAME, "b");
  secrets.set(NAME, "b");
  secrets.drop(NAME);
  secrets.drop(NAME);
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

  editElsewhere(file, (saved) => {
    saved["telegram.token"].value = "new";
    delete saved["slack.bot_token"];
    saved["github.token"] = { value: "ghp_added" };
  });
  assert.equal(secrets.get("telegram.token"), "new");
  assert.equal(told.length, 0);

  secrets.refresh();
  secrets.refresh();
  assert.deepEqual(told.map(([name]) => name).sort(), [
    "github.token",
    "slack.bot_token",
    "telegram.token",
  ]);
  assert.deepEqual(
    told.find(([name]) => name === "slack.bot_token"),
    ["slack.bot_token", null],
  );
  assert.deepEqual(
    told.find(([name]) => name === "telegram.token"),
    ["telegram.token", "new"],
  );

  editElsewhere(file, (saved) => {
    saved["gitlab.token"] = { value: "theirs" };
  });
  secrets.set("slack.app_token", "xapp-new");
  const now = JSON.parse(readFileSync(file, "utf-8")).secrets;
  assert.deepEqual(
    Object.entries(now)
      .map(([name, entry]) => [name, (entry as { value: string }).value])
      .sort(),
    [
      [NAME, "keep"],
      ["github.token", "ghp_added"],
      ["gitlab.token", "theirs"],
      ["slack.app_token", "xapp-new"],
      ["telegram.token", "new"],
    ],
  );

  const broken = path.join(temporaryFolder(), "secrets.json");
  writeFileSync(broken, "{ not json");
  assert.throws(
    () => Secrets.inHome(path.dirname(broken)),
    (error) => error instanceof SecretError && error.message.includes(broken),
  );
  assert.equal(readFileSync(broken, "utf-8"), "{ not json");
  assert.ok(existsSync(path.join(dir, "secrets.json")));
});

test("test_a_value_marked_unreadable_shows_so_until_set_and_put_runs_the_check_of_a_known_name_and_keeps_nothing_it_refuses", async () => {
  const { secrets } = store();
  secrets.markUnreadable("google.api_key");
  assert.equal(secrets.list().find((listed) => listed.name === "google.api_key")?.needsReset, true);
  assert.equal(Secrets.inHome(path.dirname(secrets.file)).needsReset("google.api_key"), true);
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
  assert.ok(secrets.list().find((listed) => listed.name === "google.api_key")?.verifiedAt);
  assert.equal(calls.length, 2);

  await assert.rejects(
    secrets.put("anthropic.api_key", "hello", { fetchFn }),
    /not an Anthropic API key/,
  );
  await secrets.put("anthropic.api_key", "sk-ant-x", { check: false });
  assert.equal(
    secrets.list().find((listed) => listed.name === "anthropic.api_key")?.verifiedAt,
    null,
  );
  assert.equal(calls.length, 2);

  await assert.rejects(secrets.put("inbox.mcp_headers", "Bearer x"), /JSON object/);
  await assert.rejects(secrets.put("inbox.mcp_headers", '{"a": 1}'), /all strings/);
  await secrets.put("inbox.mcp_headers", '{"Authorization": "Bearer x"}');
  await assert.rejects(
    secrets.put("inbox.slack_webhook", "https://example.com/x"),
    /Slack incoming webhook/,
  );
  await secrets.put("inbox.slack_webhook", "https://hooks.slack.com/services/T/B/x");
  assert.equal(calls.length, 2);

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
  const mobileRow = secrets.list().find((row) => row.name === "mobile.device_key:dev1");
  assert.deepEqual(
    [mobileRow?.label, mobileRow?.where, mobileRow?.set],
    ["Mobile device E2E key:dev1", "/mobile pair", true],
  );
  assert.equal(calls.length, 2);
});
