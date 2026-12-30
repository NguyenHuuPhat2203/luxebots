import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  type FieldNamesReport,
  migrateFieldNames,
  withCamelCaseFields,
} from "../src/core/field_names_migration.ts";
import { temporaryFolder } from "./support/helpers.ts";

const PROJECT: string = path.join("projects", "shop");
const MIGRATED_AT: Date = new Date("2026-12-30T10:00:00.000Z");
const BACKUP: string = path.join("pre-field-names", "2026-12-30T10-00-00-000Z");

const OLD_SECRETS: unknown = {
  secrets: {
    "google.api_key": {
      value: "cost_usd_is_part_of_this_value",
      updated_at: "2026-12-01",
      verified_at: null,
    },
  },
  unreadable: {},
};
const OLD_INBOX: unknown = {
  interval_s: 300,
  digest_at: "09:00",
  keep_days: 30,
  mailboxes: { outlook: { client_id: "c1", tenant_id: "t1", owner: "me" } },
  mcp: { command: "mail", env: { session_id: "kept" } },
};
const OLD_ROUTINES: unknown = [
  {
    id: "r1",
    kind: "look",
    when: "daily",
    last_run: "2026-12-29",
    last_report: "fine",
    cost_usd: 0.5,
  },
];
const OLD_QUEUE: unknown = {
  "web:1": [{ id: "q1", text: "next", images: [{ media_type: "image/png", data: "AAAA" }] }],
};
const OLD_FINISHED_EVENT: unknown = {
  role: "tech-lead",
  task_id: null,
  cost_usd: 0.1,
  output: { tasks: [{ id: "api", depends_on: ["ui"], files: [] }] },
};
const OLD_TOOL_CALL: unknown = {
  type: "trace",
  kind: "tool_use",
  channel: "web:1",
  tool: "Edit",
  input: { file_path: "a.ts", old_string: "x", task_id: "kept", duration_ms: 1 },
};
const OLD_TOOL_RESULT: unknown = {
  type: "trace",
  kind: "tool_result",
  channel: "web:1",
  input: { is_error: true, duration_ms: 400, exit_code: 2 },
};
const OLD_SUBAGENT_LINE: unknown = {
  type: "trace",
  kind: "task",
  channel: "web:1",
  input: {
    status: "running",
    task_id: "t1",
    task_type: "local_agent",
    tool_uses: 3,
    subagent_type: "explorer",
  },
};
const OLD_TOOL_SLIP: unknown = {
  type: "ask",
  kind: "tool",
  channel: "web:1",
  tool: "Bash",
  input: { command: "ls", run_in_background: true, task_id: "kept" },
};
const OLDEST_GATE_SLIP: unknown = {
  type: "ask",
  feature_id: "f1",
  gate: "spec",
  text: "ok?",
  task_id: null,
};

function plantJson(home: string, relativeFile: string, content: unknown): void {
  const file: string = path.join(home, relativeFile);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(content, null, 1));
}

function plantEvents(home: string): void {
  const database: DatabaseSync = new DatabaseSync(path.join(home, PROJECT, "events.db"));
  database.exec(
    "CREATE TABLE events (id INTEGER PRIMARY KEY, feature_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL)",
  );
  database.exec(
    "CREATE TABLE log (id INTEGER PRIMARY KEY, feature_id TEXT NOT NULL, msg TEXT NOT NULL)",
  );
  database
    .prepare("INSERT INTO events(feature_id, kind, payload) VALUES (?, ?, ?)")
    .run("f1", "agent_finished", JSON.stringify(OLD_FINISHED_EVENT));
  const insertMessage = database.prepare("INSERT INTO log(feature_id, msg) VALUES (?, ?)");
  for (const message of [
    OLD_TOOL_CALL,
    OLD_TOOL_RESULT,
    OLD_SUBAGENT_LINE,
    OLD_TOOL_SLIP,
    OLDEST_GATE_SLIP,
  ]) {
    insertMessage.run("web:1", JSON.stringify(message));
  }
  insertMessage.run("web:1", "not json at all");
  database.close();
}

function plantMemory(home: string): void {
  const database: DatabaseSync = new DatabaseSync(path.join(home, PROJECT, "memory.db"));
  database.exec("CREATE TABLE fact (id INTEGER PRIMARY KEY, replaced_by INTEGER, retiring TEXT)");
  database
    .prepare("INSERT INTO fact(retiring) VALUES (?)")
    .run(JSON.stringify({ why: "old", replaced_by: 7 }));
  database.prepare("INSERT INTO fact(retiring) VALUES (NULL)").run();
  database.close();
}

function oldHome(): string {
  const home: string = temporaryFolder();
  plantJson(home, "git.json", { on: true, poll_interval_s: 120, hosts: {} });
  plantJson(home, "secrets.json", OLD_SECRETS);
  plantJson(home, "inbox.json", OLD_INBOX);
  plantJson(home, path.join(PROJECT, "routines.json"), OLD_ROUTINES);
  plantJson(home, path.join(PROJECT, "queue.json"), OLD_QUEUE);
  plantJson(home, path.join("users", "ana", "projects", "site", "routines.json"), OLD_ROUTINES);
  writeFileSync(path.join(home, PROJECT, "copies.json"), "{ broken");
  plantEvents(home);
  plantMemory(home);
  return home;
}

function jsonOf(home: string, relativeFile: string): unknown {
  return JSON.parse(readFileSync(path.join(home, relativeFile), "utf-8"));
}

function columnOf(home: string, databaseName: string, query: string): unknown[] {
  const database: DatabaseSync = new DatabaseSync(path.join(home, PROJECT, databaseName), {
    readOnly: true,
  });
  try {
    const rows = database.prepare(query).all() as { json: string | null }[];
    return rows.map((row): unknown => {
      if (row.json === null) return null;
      try {
        return JSON.parse(row.json);
      } catch {
        return row.json;
      }
    });
  } finally {
    database.close();
  }
}

test("test_an_older_home_is_brought_to_camel_case_field_names_once_with_what_it_was_kept_beside", () => {
  const home: string = oldHome();
  const report: FieldNamesReport = migrateFieldNames(home, (): Date => MIGRATED_AT);

  assert.deepEqual(jsonOf(home, "git.json"), { on: true, pollIntervalS: 120, hosts: {} });
  assert.deepEqual(jsonOf(home, "secrets.json"), {
    secrets: {
      "google.api_key": {
        value: "cost_usd_is_part_of_this_value",
        updatedAt: "2026-12-01",
        verifiedAt: null,
      },
    },
    unreadable: {},
  });
  assert.deepEqual(jsonOf(home, "inbox.json"), {
    intervalS: 300,
    digestAt: "09:00",
    keepDays: 30,
    mailboxes: { outlook: { clientId: "c1", tenantId: "t1", owner: "me" } },
    mcp: { command: "mail", env: { session_id: "kept" } },
  });
  const routines: unknown = [
    {
      id: "r1",
      kind: "look",
      when: "daily",
      lastRun: "2026-12-29",
      lastReport: "fine",
      costUsd: 0.5,
    },
  ];
  assert.deepEqual(jsonOf(home, path.join(PROJECT, "routines.json")), routines);
  assert.deepEqual(
    jsonOf(home, path.join("users", "ana", "projects", "site", "routines.json")),
    routines,
  );
  assert.deepEqual(jsonOf(home, path.join(PROJECT, "queue.json")), {
    "web:1": [{ id: "q1", text: "next", images: [{ mediaType: "image/png", data: "AAAA" }] }],
  });
  assert.equal(readFileSync(path.join(home, PROJECT, "copies.json"), "utf-8"), "{ broken");

  assert.deepEqual(columnOf(home, "events.db", "SELECT payload AS json FROM events ORDER BY id"), [
    {
      role: "tech-lead",
      taskId: null,
      costUsd: 0.1,
      output: { tasks: [{ id: "api", dependsOn: ["ui"], files: [] }] },
    },
  ]);
  assert.deepEqual(columnOf(home, "events.db", "SELECT msg AS json FROM log ORDER BY id"), [
    OLD_TOOL_CALL,
    {
      type: "trace",
      kind: "tool_result",
      channel: "web:1",
      input: { isError: true, durationMs: 400, exitCode: 2 },
    },
    {
      type: "trace",
      kind: "task",
      channel: "web:1",
      input: {
        status: "running",
        taskId: "t1",
        taskType: "local_agent",
        toolUses: 3,
        subagent_type: "explorer",
      },
    },
    OLD_TOOL_SLIP,
    { type: "ask", gate: "spec", text: "ok?", taskId: null, channel: "f1" },
    "not json at all",
  ]);
  assert.deepEqual(columnOf(home, "memory.db", "SELECT retiring AS json FROM fact ORDER BY id"), [
    { why: "old", replacedBy: 7 },
    null,
  ]);

  assert.equal(report.backupFolder, path.join(home, BACKUP));
  assert.equal(report.changedRows, 5);
  assert.deepEqual(jsonOf(home, path.join(BACKUP, "secrets.json")), OLD_SECRETS);
  assert.deepEqual(jsonOf(home, path.join(BACKUP, PROJECT, "queue.json")), OLD_QUEUE);
  assert.ok(existsSync(path.join(home, BACKUP, PROJECT, "events.db")));
  assert.equal(readFileSync(path.join(home, "data-format"), "utf-8"), "2\n");

  const again: FieldNamesReport = migrateFieldNames(
    home,
    (): Date => new Date("2027-01-01T00:00:00.000Z"),
  );
  assert.deepEqual(again, { changedFiles: [], changedRows: 0, backupFolder: null });
  assert.deepEqual(readdirSync(path.join(home, "pre-field-names")), [path.basename(BACKUP)]);
});

test("test_a_new_home_is_marked_without_a_backup_and_a_missing_one_is_left_alone", () => {
  const home: string = temporaryFolder();
  plantJson(home, "git.json", { on: true, pollIntervalS: 60, hosts: {} });
  mkdirSync(path.join(home, PROJECT), { recursive: true });
  const database: DatabaseSync = new DatabaseSync(path.join(home, PROJECT, "events.db"));
  database.exec(
    "CREATE TABLE log (id INTEGER PRIMARY KEY, feature_id TEXT NOT NULL, msg TEXT NOT NULL)",
  );
  database
    .prepare("INSERT INTO log(feature_id, msg) VALUES (?, ?)")
    .run("web:1", JSON.stringify({ type: "human", channel: "web:1", text: "rename cost_usd" }));
  database.close();
  assert.deepEqual(migrateFieldNames(home), {
    changedFiles: [],
    changedRows: 0,
    backupFolder: null,
  });
  assert.equal(readFileSync(path.join(home, "data-format"), "utf-8"), "2\n");
  assert.equal(existsSync(path.join(home, "pre-field-names")), false);

  const missing: string = path.join(home, "nowhere");
  assert.deepEqual(migrateFieldNames(missing), {
    changedFiles: [],
    changedRows: 0,
    backupFolder: null,
  });
  assert.equal(existsSync(missing), false);
});

test("test_only_field_names_change_never_a_value_a_data_key_or_a_tools_own_arguments", () => {
  const cases: readonly [unknown, unknown][] = [
    [
      { kind: "tool_use", state: "spec_gate", reason: "read_root" },
      { kind: "tool_use", state: "spec_gate", reason: "read_root" },
    ],
    [
      { secrets: { "gmail.client_secret": { value: "v" } } },
      { secrets: { "gmail.client_secret": { value: "v" } } },
    ],
    [{ input: { cost_usd: 1 } }, { input: { cost_usd: 1 } }],
    [
      { type: "trace", kind: "result", input: { cost_usd: 1 } },
      { type: "trace", kind: "result", input: { costUsd: 1 } },
    ],
    [
      { servers: { db: { args: ["--session_id"], headers: { cost_usd: "x" } } } },
      { servers: { db: { args: ["--session_id"], headers: { cost_usd: "x" } } } },
    ],
    [
      [{ cost_usd: 1 }, 2, null, "task_id"],
      [{ costUsd: 1 }, 2, null, "task_id"],
    ],
    [
      { costUsd: 2, toString: 1, constructor: 2 },
      { costUsd: 2, toString: 1, constructor: 2 },
    ],
  ];
  for (const [old, expected] of cases) assert.deepEqual(withCamelCaseFields(old), expected);
});
