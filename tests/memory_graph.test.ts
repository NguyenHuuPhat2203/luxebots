import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { exportVault } from "../src/memory/export.ts";
import { BRIEF_HEAD, Caller, Memory, NOTHING_RECALLED } from "../src/memory/index.ts";
import { tmpDir } from "./support/helpers.ts";

const A = "aaaaaaaa";
const B = "bbbbbbbb";
const DEV = new Caller("developer", { chat: "web:1" });

function graph(tmp: string): Memory {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  return new Memory(path.join(tmp, "memory.db"), repo);
}

test("test_the_vault_is_written_from_the_graphs_reading_api_and_copies_the_notes", () => {
  // the vault is written from the graphs reading api
  const tmp = tmpDir();
  const g = graph(tmp);
  g.harness.feature(A, "Export PDF", "export the report");
  g.harness.planned(A, [["api", "software-engineer", ["src/api.py"]]]);
  g.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  });
  const { entities } = g.human.vault();
  const file = entities.find((e) => e.id === "file:src/api.py");
  assert.equal(file?.facts[0].text, "LIMIT is 10");
  assert.deepEqual(
    file?.links.map((l) => [l.rel, l.to, l.label]),
    [["<- touches", `task:${A}/api`, `${A}/api`]],
  );
  const vault = path.join(tmp, "vault");
  assert.equal(exportVault(g.human, vault), entities.length);
  const page = readFileSync(path.join(vault, "files", "src", "api.py.md"), "utf-8");
  assert.ok(page.includes("- [project] LIMIT is 10 (#1, read, "));
  assert.ok(page.includes("- <- touches [aaaaaaaa/api](../../tasks/aaaaaaaa/api.md)"));
  // the vault copies the auto memory notes as they are
  {
    const tmp = tmpDir();
    const g = new Memory(path.join(tmp, "memory.db"), null, path.join(tmp, "notes"));
    mkdirSync(path.join(tmp, "notes"));
    const body = "---\ndescription: answer in Vietnamese\n---\nThe human wants Vietnamese.\n";
    writeFileSync(path.join(tmp, "notes", "lang.md"), body, "utf-8");
    const vault = path.join(tmp, "vault");
    assert.equal(exportVault(g.human, vault), 1);
    assert.equal(readFileSync(path.join(vault, "notes", "lang.md"), "utf-8"), body);
  }
});

/** Rows of a query as arrays, from a second connection to the same file. */
function rows(db: DatabaseSync, sql: string, ...p: (string | number)[]): unknown[][] {
  return db
    .prepare(sql)
    .all(...p)
    .map((row) => Object.values(row));
}

test("test_briefs_keep_to_their_cap_count_their_reads_and_a_human_forgetting_deletes_for_good", () => {
  // a brief longer than its cap ends in a more line and counts only what it shows
  const tmp = tmpDir();
  const g = graph(tmp);
  for (let i = 0; i < 40; i++) {
    g.agents.remember(DEV, {
      text: `fact number ${i} ${"q".repeat(i)}`,
      kind: "project",
      about: ["src/api.py"],
      source: "inferred",
    });
  }
  const coder = new Caller("software-engineer", { feature: B, task: "t1" });
  const lines = g.agents.briefFiles(coder, ["src/api.py"]).split("\n");
  assert.equal(lines.length, 31); // the head, 29 facts, the more line
  assert.equal(lines[0], BRIEF_HEAD);
  assert.ok(lines[1].startsWith("- src/api.py · #"));
  assert.equal(lines[30], "...11 more: recall(about=[...])");
  const db = new DatabaseSync(path.join(tmp, "memory.db"));
  assert.deepEqual(rows(db, "SELECT COUNT(*) FROM fact WHERE used = 1"), [[29]]);
  db.close();
  // a request brief counts the reads of the decisions and facts it shows
  {
    const tmp = tmpDir();
    const g = graph(tmp);
    rejected(g);
    g.agents.remember(DEV, {
      text: "the monthly report is slow",
      kind: "project",
      about: ["reports"],
      source: "inferred",
    });
    const out = g.agents.briefRequest(
      new Caller("business-analyst", { feature: B }),
      "monthly report PDF",
    );
    assert.deepEqual(out.replace(/\d{4}-\d\d-\d\d/g, "DATE").split("\n"), [
      BRIEF_HEAD,
      `- feature ${A} "Export PDF": change gate (task api): rejected: do not call the API in the loop`,
      "- #2 project: the monthly report is slow · about reports · developer in chat, DATE · inferred",
    ]);
    const db = new DatabaseSync(path.join(tmp, "memory.db"));
    assert.deepEqual(rows(db, "SELECT id, used FROM fact ORDER BY id"), [
      [1, 1],
      [2, 1],
    ]);
    db.close();
  }
  // a human forgetting a pending fact deletes it for good
  {
    const tmp = tmpDir();
    const g = graph(tmp);
    const writer = new Caller("software-engineer", { feature: A, task: "api", gated: true });
    g.agents.remember(writer, {
      text: "the client retries twice",
      kind: "project",
      about: ["src/api.py"],
      source: "inferred",
    });
    assert.equal(g.human.forget(1, "no").text, "forgot #1");
    const db = new DatabaseSync(path.join(tmp, "memory.db"));
    assert.deepEqual(rows(db, "SELECT COUNT(*) FROM fact"), [[0]]);
    assert.deepEqual(rows(db, "SELECT COUNT(*) FROM about"), [[0]]);
    assert.deepEqual(rows(db, "SELECT COUNT(*) FROM search WHERE ref = 'fact:1'"), [[0]]);
    db.close();
    assert.equal(g.agents.recall(writer, "retries"), NOTHING_RECALLED);
  }
});

function rejected(g: Memory, fid = A): void {
  g.harness.feature(fid, "Export PDF", "export the report as PDF");
  g.harness.planned(fid, [["api", "software-engineer", ["src/api.py"]]]);
  g.harness.decided(
    fid,
    0,
    {
      gate: "change",
      task: "api",
      approved: false,
      by: "human",
      reason: "do not call the API in the loop",
    },
    ["src/api.py"],
  );
}

/** The tables a graph keeps, as lines, without the clocks (what is stored must not change). */
function dump(file: string): string[] {
  const db = new DatabaseSync(file);
  const out: string[] = [];
  const table = (name: string, sql: string) => {
    out.push(`-- ${name}`);
    for (const row of rows(db, sql)) out.push(JSON.stringify(row));
  };
  table("entity", "SELECT id, kind, name, aliases, body FROM entity ORDER BY id");
  table(
    "fact",
    "SELECT id, key, text, kind, source, quote, role, feature, task, chat, state, replaced_by, " +
      "why, retiring, confirmed, used FROM fact ORDER BY id",
  );
  table("about", "SELECT fact, entity, line, sha FROM about ORDER BY fact, entity");
  table("edge", "SELECT src, rel, dst FROM edge ORDER BY src, rel, dst");
  table("search", "SELECT ref, body FROM search ORDER BY ref");
  table("proposal", "SELECT n, op, ids, text, why FROM proposal ORDER BY n");
  db.close();
  return out.map((l) => l.replace(/"at\\?":[0-9.e+-]+/g, '"at":0'));
}

/** Everything the memory tells an agent or a human, after a run that touches each part of it. */
async function transcript(tmp: string): Promise<string> {
  const g = graph(tmp);
  mkdirSync(path.join(tmp, "notes"), { recursive: true });
  const out: string[] = [];
  const say = (label: string, text: string) => out.push(`## ${label}\n${text}`);
  const said = new Caller("developer", { chat: "web:1", heard: () => "keep LIMIT at 10, please" });
  const writer = new Caller("software-engineer", { feature: A, task: "api", gated: true });
  const other = new Caller("software-engineer", { feature: B, task: "t1" });

  rejected(g);
  g.harness.feature(B, "Faster export", "make the PDF export faster");
  g.harness.decided(
    B,
    0,
    { gate: "spec", task: null, approved: false, by: "human", reason: "too vague" },
    [],
  );
  g.harness.decided(
    B,
    1,
    { gate: "plan", task: null, approved: true, by: "human", reason: "go ahead" },
    [],
  );
  g.harness.decided(
    B,
    2,
    { gate: "plan", task: null, approved: true, by: "checks", reason: "passed" },
    [],
  );
  g.harness.changed(A, "api", ["src/api.py", "../outside.py"]);
  say(
    "read",
    g.agents.remember(DEV, {
      text: "LIMIT is 10",
      kind: "project",
      about: ["src/api.py:1"],
      source: "read",
    }).text,
  );
  say(
    "said",
    g.agents.remember(said, {
      text: "LIMIT stays 10",
      kind: "decision",
      about: ["src/api.py"],
      source: "said",
      quote: "keep  LIMIT at 10",
    }).text,
  );
  say(
    "inferred",
    g.agents.remember(DEV, {
      text: "the vendor allows 10 requests/s",
      kind: "reference",
      about: ["vendor API", "pdf export"],
      source: "inferred",
    }).text,
  );
  say(
    "similar",
    g.agents.remember(DEV, {
      text: "the vendor allows 20 requests/s",
      kind: "reference",
      about: ["vendor-api"],
      source: "inferred",
      replaces: [3],
    }).text,
  );
  say(
    "decided",
    g.agents.remember(writer, {
      text: "PDF export was dropped for the loop",
      kind: "decision",
      about: [A, "src/api.py"],
      source: "decided",
    }).text,
  );
  say(
    "pending",
    g.agents.remember(writer, {
      text: "the client retries twice",
      kind: "project",
      about: ["src/api.py:7", "Retries"],
      source: "inferred",
    }).text,
  );
  say("ask", g.agents.forget(writer, 1, "LIMIT moved", 4).text);
  say("ask again", g.agents.forget(other, 1, "no").text);
  say("forget", g.agents.forget(DEV, 3, "now 20", 4).text);
  say("no replacement", g.agents.forget(DEV, 2, "x", 77).text);
  g.harness.skillSaved("release-notes", "when releasing", "web:1");
  g.harness.skillSaved("release-notes", "when releasing, newer", "web:1");
  g.harness.steered("rule", "tests skipped", "never skip tests", "CLAUDE.md");
  say("recall file", g.agents.recall(DEV, "", ["src/api.py"]));
  say("recall history", g.agents.recall(DEV, "vendor", ["vendor API"], { retired: true }));
  say("recall writer", g.agents.recall(writer, "retries"));
  say("recall none", g.agents.recall(DEV, "unheard of words"));
  say("brief files", g.agents.briefFiles(other, ["src/api.py", "CLAUDE.md", "src/other.py"]));
  say(
    "brief request",
    g.agents.briefRequest(new Caller("business-analyst", { feature: B }), "export the PDF report"),
  );
  say("pending text", g.harness.pendingText(A, "api"));
  say("pending text ui", g.harness.pendingText(A, "ui"));
  say("overview", g.human.overview());
  for (const what of [
    "#1",
    "2",
    "src/api.py",
    A,
    `task:${A}/api`,
    "vendor API",
    "skill:release-notes",
    "#99",
    "nope",
  ]) {
    say(`show ${what}`, g.human.show(what));
  }
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  writeFileSync(
    path.join(tmp, "notes", "api.md"),
    `---\ndescription: the limit\n---\nIt is in \`src/api.py\`, see ${A}.\n`,
    "utf-8",
  );
  say("overview stale", g.human.overview());
  say("recall stale", g.agents.recall(DEV, "", ["src/api.py"]));
  g.harness.settle(A, "api", { approved: true, human: false });
  say("waiting", g.human.unownedRequests().join("\n"));
  const about = (text: string, topic: string) =>
    g.agents.remember(DEV, { text, kind: "project", about: [topic], source: "inferred" });
  about("Billing runs nightly", "billing");
  about("billing runs nightly!", "billing");
  about("PDF is built in a queue", "pdf exports");
  const found = g.cleanup.lint();
  say("lint", found.map((f) => f.line).join("\n"));
  say("context", g.cleanup.context(found));
  const shown = g.cleanup.propose([
    { op: "retire", ids: ["#8"], why: "code changed" },
    { op: "rewrite", ids: ["13", "#14"], text: "Billing runs nightly", why: "dup" },
    { op: "merge", ids: ["pdf export", "pdf exports"], why: "same thing" },
    { op: "retire", ids: ["#99"], why: "no such fact" },
    { op: "rewrite", ids: ["#4"], why: "no text" },
    { op: "delete", ids: ["#4"], why: "bad op" },
  ]);
  say("propose", shown.join("\n"));
  out.push(...dump(path.join(tmp, "memory.db")));
  say("apply 3 (merge)", g.cleanup.apply(3));
  say("apply 2 (rewrite)", g.cleanup.apply(2));
  say("apply 1 (retire)", g.cleanup.apply(1));
  say("apply 1 again", g.cleanup.apply(1));
  say("human forget", g.human.forget(1, "").text);
  say("keep", g.human.keep(1));
  say("rm", g.human.rm(9).text);
  say("rm again", g.human.rm(9).text);
  g.harness.settle(A, null, { approved: false, human: true });
  out.push(...dump(path.join(tmp, "memory.db")));
  const vault = g.human.vault();
  out.push(
    "-- vault",
    JSON.stringify(
      vault.entities.map((e) => ({
        ...e,
        facts: e.facts.map((f) => ({ ...f, at: 0, until: f.until === null ? null : 0 })),
      })),
    ),
  );
  g.harness.dropFeature(A);
  out.push(...dump(path.join(tmp, "memory.db")));
  return `${out.join("\n").replace(/\d{4}-\d\d-\d\d/g, "DATE")}\n`;
}

test("test_the_memory_tells_agents_and_humans_what_it_always_told_and_stores_what_it_always_stored", async () => {
  // the memory tells agents and humans what it always told and stores what it always stored
  const text = await transcript(tmpDir());
  const file = path.join(import.meta.dirname, "support", "fixtures", "memory_transcript.txt");
  assert.equal(text, readFileSync(file, "utf-8"));
});
