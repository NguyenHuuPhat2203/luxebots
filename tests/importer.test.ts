import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { importHome } from "../src/importer.ts";
import { Graph } from "../src/memory.ts";
import { Feature, State } from "../src/orchestrator/state.ts";
import { EventStore, Links } from "../src/orchestrator/store.ts";
import { UiLog } from "../src/uilog.ts";
import { tmpDir } from "./helpers.ts";

const SOURCE = path.join(import.meta.dirname, "fixtures", "hrstcrew-home");
const PROJECT = "projects/C-fixture-repo";

const USER_PROJECT = "users/alice/projects/web";
// git keeps no empty folder: a company server's `cwd/` is made here
mkdirSync(path.join(SOURCE, USER_PROJECT, "cwd"), { recursive: true });
function hashTree(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string) => {
    for (const n of readdirSync(d).sort()) {
      const p = path.join(d, n);
      h.update(path.relative(SOURCE, p));
      if (statSync(p).isDirectory()) walk(p);
      else h.update(readFileSync(p));
    }
  };
  walk(dir);
  return h.digest("hex");
}

const fresh = () => path.join(tmpDir(), ".luxebots");

test("test_import_copies_a_project_that_reads_back", () => {
  const target = fresh();
  const before = hashTree(SOURCE);
  const r = importHome(SOURCE, target);
  assert.ok(r.copied.includes(`${PROJECT}/events.db`));
  assert.ok(r.notes.some((n) => n.includes("twice")));
  assert.equal(hashTree(SOURCE), before);

  const dir = path.join(target, PROJECT);
  const store = new EventStore(path.join(dir, "events.db"));
  const [fid] = store.featureIds();
  const f = Feature.replay(fid, store.load(fid));
  assert.equal(f.state, State.EXECUTING);
  assert.equal(new UiLog(path.join(dir, "events.db")).load(fid).length, 1);
  assert.equal(new Links(path.join(dir, "links.json")).chat(fid), "web:1");
  const facts = new Graph(path.join(dir, "memory.db"), null).human.facts();
  assert.deepEqual(
    facts.map((x) => x.text),
    ["API limit is 10 per second"],
  );
  assert.equal(readFileSync(path.join(target, "settings.json"), "utf-8").includes("\r\n"), true);
  assert.ok(existsSync(path.join(dir, "memory", "MEMORY.md")));
  assert.ok(existsSync(path.join(target, "claude", "projects", "t.jsonl")));
});

test("test_import_turns_telegram_off", () => {
  const target = fresh();
  importHome(SOURCE, target);
  const cfg = JSON.parse(readFileSync(path.join(target, "telegram.json"), "utf-8"));
  assert.equal(cfg.on, false);
  assert.equal(cfg.token, "t0k3n");
  assert.equal(JSON.parse(readFileSync(path.join(SOURCE, "telegram.json"), "utf-8")).on, true);
});

test("test_import_leaves_credentials_and_tokens_behind", () => {
  const target = fresh();
  const r = importHome(SOURCE, target);
  assert.equal(existsSync(path.join(target, "claude", ".credentials.json")), false);
  assert.equal(existsSync(path.join(target, "inbox.token")), false);
  assert.ok(r.skipped.includes("claude/.credentials.json"));
  assert.ok(r.skipped.includes("inbox.token"));
});

test("test_import_refuses_an_existing_target_unless_forced", () => {
  const target = fresh();
  importHome(SOURCE, target);
  assert.throws(() => importHome(SOURCE, target), /already exists/);
  const r = importHome(SOURCE, target, { force: true });
  assert.ok(r.copied.includes(`${PROJECT}/memory.db`));
});

test("test_import_snapshots_the_inbox_and_copies_its_mock_mailbox", () => {
  const target = fresh();
  const r = importHome(SOURCE, target);
  assert.ok(r.copied.includes("inbox.db"));
  assert.ok(r.copied.includes("inbox-mock/001.json"));
  assert.ok(r.copied.includes("inbox-mock/calendar/day.json"));
  const db = new DatabaseSync(path.join(target, "inbox.db"), { readOnly: true });
  try {
    const state = Object.fromEntries(
      (db.prepare("SELECT key, value FROM state").all() as { key: string; value: string }[]).map(
        (x) => [x.key, x.value],
      ),
    );
    assert.deepEqual(state, {
      cursor: "c-1",
      digest_day: "2026-11-15",
      digest_since: "2026-11-15T01:00:00Z",
      cost_usd: "0.25",
    });
    const mail = db.prepare("SELECT id, summary, pending FROM mail").all();
    assert.deepEqual({ ...mail[0] }, { id: "m1", summary: "a quote", pending: 0 });
  } finally {
    db.close();
  }
  assert.equal(readdirSync(path.join(target, "inbox-mock")).length, 5); // 4 mails and calendar/
});

test("test_import_copies_a_company_servers_user_projects_like_projects", () => {
  const target = fresh();
  const r = importHome(SOURCE, target);
  const dir = path.join(target, USER_PROJECT);
  const store = new EventStore(path.join(dir, "events.db"));
  const [fid] = store.featureIds();
  assert.equal(fid, "a11ce001");
  assert.equal(Feature.replay(fid, store.load(fid)).state, State.EXECUTING);
  assert.equal(new Links(path.join(dir, "links.json")).chat(fid), "web:1");
  assert.equal(readFileSync(path.join(dir, "repo.txt"), "utf-8"), "web");
  assert.ok(r.copied.includes(`${USER_PROJECT}/events.db`));
  assert.ok(r.copied.includes(`${USER_PROJECT}/cwd`)); // an empty folder, made
  assert.ok(statSync(path.join(dir, "cwd")).isDirectory());
});

test("test_import_lists_every_entry_of_a_project_it_does_not_copy", () => {
  const r = importHome(SOURCE, fresh());
  assert.ok(r.skipped.includes(`${PROJECT}/stray.txt`));
  assert.ok(r.skipped.includes(`${USER_PROJECT}/stray.txt`));
  assert.ok(!r.skipped.some((s) => s.endsWith("/events.db") || s.endsWith("/cwd")));
});

test("test_import_says_the_claude_login_is_not_copied", () => {
  const r = importHome(SOURCE, fresh());
  assert.ok(r.notes.includes("claude/.credentials.json not copied: /login again in the web UI"));
});
