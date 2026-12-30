import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { exportVault } from "../src/memory/export.ts";
import {
  BRIEF_HEAD,
  Caller,
  Memory,
  NOTHING_RECALLED,
  type WriteOutcome,
} from "../src/memory/index.ts";
import { temporaryFolder } from "./support/helpers.ts";

const FEATURE_A = "aaaaaaaa";
const FEATURE_B = "bbbbbbbb";
const DEVELOPER = new Caller("developer", { chat: "web:1" });

function graph(tmp: string): Memory {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  return new Memory(path.join(tmp, "memory.db"), repo);
}

test("test_the_vault_is_written_from_the_graphs_reading_api_and_copies_the_notes", () => {
  const tmp = temporaryFolder();
  const memory = graph(tmp);
  memory.harness.recordFeature(FEATURE_A, "Export PDF", "export the report");
  memory.harness.recordPlan(FEATURE_A, [
    { id: "api", role: "software-engineer", files: ["src/api.py"] },
  ]);
  memory.agents.remember(DEVELOPER, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  });
  const { entities } = memory.human.vault();
  const file = entities.find((e) => e.id === "file:src/api.py");
  assert.equal(file?.facts[0].text, "LIMIT is 10");
  assert.deepEqual(
    file?.links.map((l) => [l.rel, l.target, l.label]),
    [["<- touches", `task:${FEATURE_A}/api`, `${FEATURE_A}/api`]],
  );
  const vault = path.join(tmp, "vault");
  assert.equal(exportVault(memory.human, vault), entities.length);
  const page = readFileSync(path.join(vault, "files", "src", "api.py.md"), "utf-8");
  assert.ok(page.includes("- [project] LIMIT is 10 (#1, read, "));
  assert.ok(page.includes("- <- touches [aaaaaaaa/api](../../tasks/aaaaaaaa/api.md)"));
  const theVaultCopiesTheAutoMemoryNotesAsTheyAre = (): void => {
    const tmp = temporaryFolder();
    const memory = new Memory(path.join(tmp, "memory.db"), null, path.join(tmp, "notes"));
    mkdirSync(path.join(tmp, "notes"));
    const body = "---\ndescription: answer in Vietnamese\n---\nThe human wants Vietnamese.\n";
    writeFileSync(path.join(tmp, "notes", "lang.md"), body, "utf-8");
    const vault = path.join(tmp, "vault");
    assert.equal(exportVault(memory.human, vault), 1);
    assert.equal(readFileSync(path.join(vault, "notes", "lang.md"), "utf-8"), body);
  };
  theVaultCopiesTheAutoMemoryNotesAsTheyAre();
});

function rows(
  database: DatabaseSync,
  sql: string,
  ...parameters: (string | number)[]
): unknown[][] {
  return database
    .prepare(sql)
    .all(...parameters)
    .map((row) => Object.values(row));
}

test("test_briefs_keep_to_their_cap_count_their_reads_and_a_human_forgetting_deletes_for_good", () => {
  const tmp = temporaryFolder();
  const memory = graph(tmp);
  for (let i = 0; i < 40; i++) {
    memory.agents.remember(DEVELOPER, {
      text: `fact number ${i} ${"q".repeat(i)}`,
      kind: "project",
      about: ["src/api.py"],
      source: "inferred",
    });
  }
  const coder = new Caller("software-engineer", { feature: FEATURE_B, task: "t1" });
  const lines = memory.agents.briefFiles(coder, ["src/api.py"]).split("\n");
  assert.equal(lines.length, 31, "the head, 29 facts, the more line");
  assert.equal(lines[0], BRIEF_HEAD);
  assert.ok(lines[1].startsWith("- src/api.py · #"));
  assert.equal(lines[30], "...11 more: recall(about=[...])");
  const database = new DatabaseSync(path.join(tmp, "memory.db"));
  assert.deepEqual(rows(database, "SELECT COUNT(*) FROM fact WHERE used = 1"), [[29]]);
  database.close();
  const aRequestBriefCountsTheReadsOfTheDecisionsAndFactsItShows = (): void => {
    const tmp = temporaryFolder();
    const memory = graph(tmp);
    rejected(memory);
    memory.agents.remember(DEVELOPER, {
      text: "the monthly report is slow",
      kind: "project",
      about: ["reports"],
      source: "inferred",
    });
    const out = memory.agents.briefRequest(
      new Caller("business-analyst", { feature: FEATURE_B }),
      "monthly report PDF",
    );
    assert.deepEqual(out.replace(/\d{4}-\d\d-\d\d/g, "DATE").split("\n"), [
      BRIEF_HEAD,
      `- feature ${FEATURE_A} "Export PDF": change gate (task api): rejected: do not call the API in the loop`,
      "- #2 project: the monthly report is slow · about reports · developer in chat, DATE · inferred",
    ]);
    const database = new DatabaseSync(path.join(tmp, "memory.db"));
    assert.deepEqual(rows(database, "SELECT id, used FROM fact ORDER BY id"), [
      [1, 1],
      [2, 1],
    ]);
    database.close();
  };
  aRequestBriefCountsTheReadsOfTheDecisionsAndFactsItShows();
  const aHumanForgettingAPendingFactDeletesItForGood = (): void => {
    const tmp = temporaryFolder();
    const memory = graph(tmp);
    const writer = new Caller("software-engineer", {
      feature: FEATURE_A,
      task: "api",
      writesWaitForGate: true,
    });
    memory.agents.remember(writer, {
      text: "the client retries twice",
      kind: "project",
      about: ["src/api.py"],
      source: "inferred",
    });
    assert.equal(memory.human.forget(1, "no").text, "forgot #1");
    const database = new DatabaseSync(path.join(tmp, "memory.db"));
    assert.deepEqual(rows(database, "SELECT COUNT(*) FROM fact"), [[0]]);
    assert.deepEqual(rows(database, "SELECT COUNT(*) FROM about"), [[0]]);
    assert.deepEqual(rows(database, "SELECT COUNT(*) FROM search WHERE ref = 'fact:1'"), [[0]]);
    database.close();
    assert.equal(memory.agents.recall(writer, { query: "retries" }), NOTHING_RECALLED);
  };
  aHumanForgettingAPendingFactDeletesItForGood();
});

function rejected(memory: Memory, fid = FEATURE_A): void {
  memory.harness.recordFeature(fid, "Export PDF", "export the report as PDF");
  memory.harness.recordPlan(fid, [{ id: "api", role: "software-engineer", files: ["src/api.py"] }]);
  memory.harness.recordDecision(
    fid,
    0,
    {
      gate: "change",
      task: "api",
      approved: false,
      decidedBy: "human",
      reason: "do not call the API in the loop",
    },
    ["src/api.py"],
  );
}

function dump(file: string): string[] {
  const database = new DatabaseSync(file);
  const out: string[] = [];
  const table = (name: string, sql: string): void => {
    out.push(`-- ${name}`);
    for (const row of rows(database, sql)) out.push(JSON.stringify(row));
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
  database.close();
  return out.map((l) => l.replace(/"at\\?":[0-9.e+-]+/g, '"at":0'));
}

async function transcript(tmp: string): Promise<string> {
  const memory = graph(tmp);
  mkdirSync(path.join(tmp, "notes"), { recursive: true });
  const out: string[] = [];
  const say = (label: string, text: string): number => out.push(`## ${label}\n${text}`);
  const said = new Caller("developer", {
    chat: "web:1",
    humanWords: (): string => "keep LIMIT at 10, please",
  });
  const writer = new Caller("software-engineer", {
    feature: FEATURE_A,
    task: "api",
    writesWaitForGate: true,
  });
  const other = new Caller("software-engineer", { feature: FEATURE_B, task: "t1" });

  rejected(memory);
  memory.harness.recordFeature(FEATURE_B, "Faster export", "make the PDF export faster");
  memory.harness.recordDecision(
    FEATURE_B,
    0,
    { gate: "spec", task: null, approved: false, decidedBy: "human", reason: "too vague" },
    [],
  );
  memory.harness.recordDecision(
    FEATURE_B,
    1,
    { gate: "plan", task: null, approved: true, decidedBy: "human", reason: "go ahead" },
    [],
  );
  memory.harness.recordDecision(
    FEATURE_B,
    2,
    { gate: "plan", task: null, approved: true, decidedBy: "checks", reason: "passed" },
    [],
  );
  memory.harness.recordChangedFiles(FEATURE_A, "api", ["src/api.py", "../outside.py"]);
  say(
    "read",
    memory.agents.remember(DEVELOPER, {
      text: "LIMIT is 10",
      kind: "project",
      about: ["src/api.py:1"],
      source: "read",
    }).text,
  );
  say(
    "said",
    memory.agents.remember(said, {
      text: "LIMIT stays 10",
      kind: "decision",
      about: ["src/api.py"],
      source: "said",
      quote: "keep  LIMIT at 10",
    }).text,
  );
  say(
    "inferred",
    memory.agents.remember(DEVELOPER, {
      text: "the vendor allows 10 requests/s",
      kind: "reference",
      about: ["vendor API", "pdf export"],
      source: "inferred",
    }).text,
  );
  say(
    "similar",
    memory.agents.remember(DEVELOPER, {
      text: "the vendor allows 20 requests/s",
      kind: "reference",
      about: ["vendor-api"],
      source: "inferred",
      replaces: [3],
    }).text,
  );
  say(
    "decided",
    memory.agents.remember(writer, {
      text: "PDF export was dropped for the loop",
      kind: "decision",
      about: [FEATURE_A, "src/api.py"],
      source: "decided",
    }).text,
  );
  say(
    "pending",
    memory.agents.remember(writer, {
      text: "the client retries twice",
      kind: "project",
      about: ["src/api.py:7", "Retries"],
      source: "inferred",
    }).text,
  );
  say("ask", memory.agents.forget(writer, 1, "LIMIT moved", 4).text);
  say("ask again", memory.agents.forget(other, 1, "no").text);
  say("forget", memory.agents.forget(DEVELOPER, 3, "now 20", 4).text);
  say("no replacement", memory.agents.forget(DEVELOPER, 2, "x", 77).text);
  memory.harness.skillSaved("release-notes", "when releasing", "web:1");
  memory.harness.skillSaved("release-notes", "when releasing, newer", "web:1");
  memory.harness.recordRetroChoice("rule", "tests skipped", "never skip tests", "CLAUDE.md");
  say("recall file", memory.agents.recall(DEVELOPER, { about: ["src/api.py"] }));
  say(
    "recall history",
    memory.agents.recall(DEVELOPER, { query: "vendor", about: ["vendor API"], retired: true }),
  );
  say("recall writer", memory.agents.recall(writer, { query: "retries" }));
  say("recall none", memory.agents.recall(DEVELOPER, { query: "unheard of words" }));
  say("brief files", memory.agents.briefFiles(other, ["src/api.py", "CLAUDE.md", "src/other.py"]));
  say(
    "brief request",
    memory.agents.briefRequest(
      new Caller("business-analyst", { feature: FEATURE_B }),
      "export the PDF report",
    ),
  );
  say("pending text", memory.harness.pendingText(FEATURE_A, "api"));
  say("pending text ui", memory.harness.pendingText(FEATURE_A, "ui"));
  say("overview", memory.human.overview());
  for (const what of [
    "#1",
    "2",
    "src/api.py",
    FEATURE_A,
    `task:${FEATURE_A}/api`,
    "vendor API",
    "skill:release-notes",
    "#99",
    "nope",
  ]) {
    say(`show ${what}`, memory.human.show(what));
  }
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  writeFileSync(
    path.join(tmp, "notes", "api.md"),
    `---\ndescription: the limit\n---\nIt is in \`src/api.py\`, see ${FEATURE_A}.\n`,
    "utf-8",
  );
  say("overview stale", memory.human.overview());
  say("recall stale", memory.agents.recall(DEVELOPER, { about: ["src/api.py"] }));
  memory.harness.settle(FEATURE_A, "api", { approved: true, human: false });
  say("waiting", memory.human.unownedRequests().join("\n"));
  const about = (text: string, topic: string): WriteOutcome =>
    memory.agents.remember(DEVELOPER, {
      text,
      kind: "project",
      about: [topic],
      source: "inferred",
    });
  about("Billing runs nightly", "billing");
  about("billing runs nightly!", "billing");
  about("PDF is built in a queue", "pdf exports");
  const found = memory.cleanup.lint();
  say("lint", found.map((f) => f.line).join("\n"));
  say("context", memory.cleanup.context(found));
  const shown = memory.cleanup.propose([
    { op: "retire", ids: ["#8"], why: "code changed" },
    { op: "rewrite", ids: ["13", "#14"], text: "Billing runs nightly", why: "dup" },
    { op: "merge", ids: ["pdf export", "pdf exports"], why: "same thing" },
    { op: "retire", ids: ["#99"], why: "no such fact" },
    { op: "rewrite", ids: ["#4"], why: "no text" },
    { op: "delete", ids: ["#4"], why: "bad op" },
  ]);
  say("propose", shown.join("\n"));
  out.push(...dump(path.join(tmp, "memory.db")));
  say("apply 3 (merge)", memory.cleanup.apply(3));
  say("apply 2 (rewrite)", memory.cleanup.apply(2));
  say("apply 1 (retire)", memory.cleanup.apply(1));
  say("apply 1 again", memory.cleanup.apply(1));
  say("human forget", memory.human.forget(1, "").text);
  say("keep", memory.human.declineRetirement(1));
  say("rm", memory.human.deleteFact(9).text);
  say("rm again", memory.human.deleteFact(9).text);
  memory.harness.settle(FEATURE_A, null, { approved: false, human: true });
  out.push(...dump(path.join(tmp, "memory.db")));
  const vault = memory.human.vault();
  out.push(
    "-- vault",
    JSON.stringify(
      vault.entities.map((e) => ({
        ...e,
        facts: e.facts.map((f) => ({ ...f, writtenAt: 0, until: f.until === null ? null : 0 })),
      })),
    ),
  );
  memory.harness.dropFeature(FEATURE_A);
  out.push(...dump(path.join(tmp, "memory.db")));
  return `${out.join("\n").replace(/\d{4}-\d\d-\d\d/g, "DATE")}\n`;
}

test("test_the_memory_tells_agents_and_humans_what_it_always_told_and_stores_what_it_always_stored", async () => {
  const text = await transcript(temporaryFolder());
  const file = path.join(import.meta.dirname, "support", "fixtures", "memory_transcript.txt");
  assert.equal(text, readFileSync(file, "utf-8"));
});
