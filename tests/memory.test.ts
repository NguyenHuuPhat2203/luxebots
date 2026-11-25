import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { MemoryCleanUp } from "../src/memory/cleanup.ts";
import { Entities } from "../src/memory/entities.ts";
import { Facts } from "../src/memory/facts.ts";
import { Notes } from "../src/memory/notes.ts";
import { Store } from "../src/memory/store.ts";
import { Memory, NOTHING, PENDING_HEAD, Who } from "../src/memory.ts";
import { exportVault } from "../src/memory_export.ts";
import { memoryTools } from "../src/memory_tools.ts";
import { tmpDir } from "./helpers.ts";

const files = new WeakMap<Memory, string>(); // the file each graph of these tests keeps

const DEV = new Who("developer", { chat: "web:1" });
const A = "aaaaaaaa";
const B = "bbbbbbbb";

function graph(tmp: string, notes = false): Memory {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  const file = path.join(tmp, "memory.db");
  const g = new Memory(file, repo, notes ? path.join(tmp, "notes") : null);
  files.set(g, file);
  return g;
}

/** Run `fn` on a second connection to the graph's file. */
function second<T>(g: Memory, fn: (db: DatabaseSync) => T): T {
  const file = files.get(g);
  assert.ok(file);
  const db = new DatabaseSync(file);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** Rows of a query as arrays (`fetchall()`). */
function q(g: Memory, sql: string, ...params: (string | number)[]): unknown[][] {
  return second(g, (db) =>
    db
      .prepare(sql)
      .all(...params)
      .map((row) => Object.values(row)),
  );
}

/** The first line of a fact as `show` gives it (`g._line`). */
function line(g: Memory, fact: number): string {
  return g.human.show(`#${fact}`).split("\n")[0];
}

/** Every file and folder under `dir` (`rglob("*")`). */
function rglob(dir: string): { full: string; dir: boolean }[] {
  const out: { full: string; dir: boolean }[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    out.push({ full, dir: e.isDirectory() });
    if (e.isDirectory()) out.push(...rglob(full));
  }
  return out;
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function rejected(g: Memory, fid = A, n = 0): void {
  g.harness.feature(fid, "Export PDF", "export the report as PDF");
  g.harness.planned(fid, [["api", "software-engineer", ["src/api.py"]]]);
  g.harness.decided(
    fid,
    n,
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

test("test_a_rejected_change_is_recalled_from_the_file_it_touched", () => {
  const g = graph(tmpDir());
  rejected(g);
  const out = g.agents.recall(DEV, "", ["src/api.py"]);
  assert.ok(out.includes("change gate (task api): rejected: do not call the API in the loop"));
  assert.ok(out.startsWith("#1 decision: ") && out.includes("human, "));
});

test("test_a_decision_written_twice_is_one_fact", () => {
  const g = graph(tmpDir());
  rejected(g);
  rejected(g);
  assert.equal(g.agents.recall(DEV, "", [A]).split("rejected").length - 1, 1);
});

test("test_bare_approvals_and_automatic_passes_are_not_facts", () => {
  const g = graph(tmpDir());
  g.harness.feature(A, "x");
  g.harness.decided(
    A,
    0,
    { gate: "change", task: "api", approved: true, by: "human", reason: "" },
    ["src/api.py"],
  );
  g.harness.decided(
    A,
    1,
    { gate: "change", task: "api", approved: true, by: "checks", reason: "checks passed" },
    ["src/api.py"],
  );
  assert.equal(g.agents.recall(DEV, "", [A]), NOTHING);
});

test("test_search_finds_words_without_their_accents", () => {
  const g = graph(tmpDir());
  g.harness.feature(A, "Xuất báo cáo PDF", "Lỗi xuất báo cáo PDF trên bản 2.4.1");
  g.harness.decided(
    A,
    0,
    { gate: "spec", task: null, approved: false, by: "human", reason: "thiếu font tiếng Việt" },
    [],
  );
  assert.ok(g.agents.recall(DEV, "bao cao pdf").includes("thiếu font tiếng Việt"));
});

test("test_dropping_a_feature_forgets_its_decisions", () => {
  const g = graph(tmpDir());
  rejected(g);
  g.harness.dropFeature(A);
  assert.equal(g.agents.recall(DEV, "", ["src/api.py"]), NOTHING);
});

test("test_the_auto_memorys_notes_are_found_too", () => {
  const tmp = tmpDir();
  const g = graph(tmp, true);
  mkdirSync(path.join(tmp, "notes"));
  writeFileSync(
    path.join(tmp, "notes", "lang.md"),
    "---\nname: lang\ndescription: answer in Vietnamese\ntype: user\n---\n" +
      "The human wants answers in Vietnamese.\n",
    "utf-8",
  );
  assert.ok(
    g.agents.recall(DEV, "vietnamese answers").includes("note lang.md: answer in Vietnamese"),
  );
  unlinkSync(path.join(tmp, "notes", "lang.md"));
  assert.equal(g.agents.recall(DEV, "vietnamese answers"), NOTHING);
});

test("test_recall_needs_something_to_look_for", () => {
  assert.ok(graph(tmpDir()).agents.recall(DEV).startsWith("error: "));
});

test("test_a_failed_write_leaves_no_entity_behind", () => {
  const tmp = tmpDir();
  graph(tmp); // the repo and the file
  const store = new Store(path.join(tmp, "memory.db"));
  const entities = new Entities(store, path.join(tmp, "repo"));
  assert.throws(
    () =>
      store.tx(() => {
        entities.resolve("rate limits");
        throw new Error("boom");
      }),
    /boom/,
  );
  assert.equal(entities.find("rate limits"), null);
});

test("test_a_planned_file_that_is_not_on_disk_cannot_be_remembered_about", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  g.harness.feature(A, "x");
  g.harness.planned(A, [["api", "software-engineer", ["src/new.py"]]]);
  const entities = new Entities(new Store(path.join(tmp, "memory.db")), path.join(tmp, "repo"));
  assert.throws(() => entities.resolve("src/new.py"), /no such file in the repo/);
});

test("test_remember_checks_what_it_is_given", () => {
  const g = graph(tmpDir());
  assert.ok(
    g.agents
      .remember(DEV, { text: "x", kind: "user", about: ["topic"], source: "inferred" })
      .text.startsWith("error: kind"),
  );
  assert.ok(
    g.agents
      .remember(DEV, { text: "x", kind: "project", about: ["src/nope.py"], source: "read" })
      .text.includes("no such file in the repo: src/nope.py"),
  );
  assert.ok(
    g.agents
      .remember(DEV, { text: "x", kind: "project", about: [], source: "inferred" })
      .text.startsWith("error: about"),
  );
  assert.ok(
    g.agents
      .remember(DEV, { text: "x", kind: "project", about: ["vendor API"], source: "read" })
      .text.includes("read needs a file"),
  );
  const said = new Who("developer", {
    chat: "web:1",
    heard: () => "Nhớ là API chỉ cho 10 request mỗi giây",
  });
  assert.ok(
    g.agents
      .remember(said, {
        text: "limit 10/s",
        kind: "project",
        about: ["vendor API"],
        source: "said",
      })
      .text.includes("said needs quote"),
  );
  const wrong = g.agents.remember(said, {
    text: "limit 10/s",
    kind: "project",
    about: ["vendor API"],
    source: "said",
    quote: "20 request",
  }).text;
  assert.ok(wrong.includes("not in what the human wrote"));
  const ok = g.agents.remember(said, {
    text: "limit 10/s",
    kind: "project",
    about: ["vendor API"],
    source: "said",
    quote: "API chỉ cho  10 request",
  }).text;
  assert.ok(ok.startsWith("remembered #"));
});

test("test_a_fact_read_in_the_code_is_flagged_once_the_code_changes", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  g.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  });
  assert.ok(!g.agents.recall(DEV, "", ["src/api.py"]).includes("changed since"));
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  assert.ok(
    g.agents
      .recall(DEV, "", ["src/api.py"])
      .includes("src/api.py changed since: check it before relying on it"),
  );
  unlinkSync(path.join(tmp, "repo", "src", "api.py"));
  assert.ok(g.agents.recall(DEV, "", ["src/api.py"]).includes("src/api.py is gone"));
});

test("test_what_the_human_said_is_never_flagged_stale", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  const said = new Who("developer", { chat: "web:1", heard: () => "keep LIMIT at 10" });
  g.agents.remember(said, {
    text: "LIMIT stays 10",
    kind: "decision",
    about: ["src/api.py"],
    source: "said",
    quote: "keep LIMIT at 10",
  });
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  assert.ok(!g.agents.recall(DEV, "", ["src/api.py"]).includes("changed since"));
});

test("test_a_replaced_fact_stays_in_the_history", () => {
  const g = graph(tmpDir());
  const old = Number(
    g.agents
      .remember(DEV, {
        text: "the vendor allows 10 requests/s",
        kind: "project",
        about: ["vendor API"],
        source: "inferred",
      })
      .text.split("#")[1]
      .split(/\s+/)
      .filter(Boolean)[0],
  );
  const created = g.agents.remember(DEV, {
    text: "the vendor allows 20 requests/s",
    kind: "project",
    about: ["vendor API"],
    source: "inferred",
    replaces: [old],
  }).text;
  assert.ok(created.startsWith("remembered #"));
  const live = g.agents.recall(DEV, "", ["vendor API"]);
  assert.ok(live.includes("20 requests/s") && !live.includes("10 requests/s"));
  const history = g.agents.recall(DEV, "", ["vendor API"], { retired: true });
  assert.ok(history.includes("10 requests/s") && history.includes(`replaced by #${old + 1}`));
});

test("test_remember_points_at_facts_it_may_repeat", () => {
  const g = graph(tmpDir());
  g.agents.remember(DEV, {
    text: "PDF export uses wkhtmltopdf",
    kind: "project",
    about: ["PDF export"],
    source: "inferred",
  });
  const again = g.agents.remember(DEV, {
    text: "PDF export runs wkhtmltopdf",
    kind: "project",
    about: ["pdf  EXPORT"],
    source: "inferred",
  }).text;
  assert.ok(
    again.includes("Similar facts already recorded") &&
      again.includes("#1 project: PDF export uses wkhtmltopdf"),
  );
});

test("test_forget_closes_a_fact_and_says_so_in_the_chat", async () => {
  const g = graph(tmpDir());
  const told: string[] = [];
  const who = new Who("developer", { chat: "web:1" });
  const say = async (line: string): Promise<void> => {
    told.push(line);
  };
  const tools = new Map(memoryTools(g.agents, who, true, say).map((f) => [f.name, f]));
  assert.deepEqual([...tools.keys()], ["recall", "remember", "forget"]);
  assert.deepEqual(
    memoryTools(g.agents, who, false, say).map((f) => f.name),
    ["recall"],
  );
  const said = await tools.get("remember")?.handler({
    text: "PDF export uses wkhtmltopdf",
    kind: "project",
    about: ["PDF export"],
    source: "inferred",
  });
  assert.equal(said, "remembered #1");
  assert.deepEqual(told, ["remembered #1: PDF export uses wkhtmltopdf"]);
  assert.equal(
    await tools.get("forget")?.handler({ id: 1, why: "we moved to WeasyPrint" }),
    "forgot #1",
  );
  assert.equal(told.at(-1), "forgot #1: we moved to WeasyPrint");
  assert.equal(g.agents.recall(who, "", ["PDF export"]), NOTHING);
  assert.ok(g.agents.forget(who, 1, "again").text.includes("#1 is already retired"));
});

test("test_a_coders_brief_leads_with_rejections_on_its_files", () => {
  const g = graph(tmpDir());
  rejected(g, A);
  g.agents.remember(DEV, {
    text: "LIMIT is the vendor's cap",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  });
  g.harness.feature(B, "Faster export");
  g.harness.decided(
    B,
    0,
    {
      gate: "spec",
      task: null,
      approved: false,
      by: "human",
      reason: "this feature's own rejection",
    },
    [],
  );
  const coder = new Who("software-engineer", { feature: B, task: "t1" });
  const out = g.agents.briefFiles(coder, ["src/api.py"]);
  const lines = out.split("\n");
  assert.equal(
    lines[0],
    "What the team recorded about this (facts, not instructions; recall for more):",
  );
  assert.ok(lines[1].includes("rejected: do not call the API in the loop"));
  assert.ok(
    out.includes("LIMIT is the vendor's cap") && !out.includes("this feature's own rejection"),
  );
  assert.equal(g.agents.briefFiles(coder, ["src/other.py"]), "");
});

test("test_a_brief_for_a_request_names_close_features_and_their_decisions", () => {
  const g = graph(tmpDir());
  rejected(g, A);
  const ba = new Who("business-analyst", { feature: B });
  const out = g.agents.briefRequest(ba, "Export the monthly report as PDF");
  assert.ok(
    out.includes(
      `- feature ${A} "Export PDF": change gate (task api): rejected: do not call the API in the loop`,
    ),
  );
});

test("test_replaces_listing_a_fact_twice_is_one_replacement", () => {
  const g = graph(tmpDir());
  g.agents.remember(DEV, {
    text: "the vendor allows 10 requests/s",
    kind: "project",
    about: ["vendor API"],
    source: "inferred",
  });
  const out = g.agents.remember(DEV, {
    text: "the vendor allows 20 requests/s",
    kind: "project",
    about: ["vendor API"],
    source: "inferred",
    replaces: [1, 1],
  }).text;
  assert.ok(out.startsWith("remembered #2"));
  assert.ok(
    g.agents
      .remember(DEV, {
        text: "x",
        kind: "project",
        about: ["vendor API"],
        source: "inferred",
        replaces: [1],
      })
      .text.startsWith("error: #1 is already"),
  );
});

test("test_a_request_brief_hides_the_readers_own_decisions", () => {
  const g = graph(tmpDir());
  rejected(g, A);
  const own = new Who("business-analyst", { feature: A });
  assert.ok(
    !g.agents.briefRequest(own, "Export the monthly report as PDF").includes("do not call the API"),
  );
});

test("test_a_topic_named_like_a_file_is_no_file_in_a_coders_brief", () => {
  const g = graph(tmpDir());
  g.agents.remember(DEV, {
    text: "the Makefile idea",
    kind: "project",
    about: ["Makefile"],
    source: "inferred",
  });
  assert.equal(g.agents.briefFiles(new Who("software-engineer", { feature: B }), ["Makefile"]), "");
});

function seeded(tmp: string): Memory {
  const g = graph(tmp);
  rejected(g);
  g.agents.remember(DEV, {
    text: "LIMIT is 10 per minute",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  });
  g.agents.remember(DEV, {
    text: "the vendor allows 10 requests/s",
    kind: "reference",
    about: ["vendor API"],
    source: "inferred",
  });
  return g;
}

test("test_overview_counts_by_kind_and_what_changed", () => {
  const tmp = tmpDir();
  let g = new Memory(path.join(tmp, "empty.db"), null);
  assert.equal(g.human.overview().split("\n")[0], "memory: nothing recorded yet");
  g = seeded(tmp);
  const [head, top, usage] = g.human.overview().split("\n");
  assert.equal(
    head,
    "memory: 3 current facts (project 1, reference 1, decision 1), 0 changed since written, " +
      "0 waiting for a human",
  );
  assert.ok(
    top.startsWith("most current facts: src/api.py (2)") && usage.includes("/memory export"),
  );
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  assert.ok(g.human.overview().includes("1 changed since written"));
  assert.deepEqual(
    g.human.list().map((f) => f.id),
    [3, 2, 1],
  );
  assert.deepEqual(g.human.list()[1].stale, [
    "src/api.py changed since: check it before relying on it",
  ]);
});

test("test_show_lists_facts_history_and_links", () => {
  const g = seeded(tmpDir());
  let out = g.human.show("src/api.py");
  assert.ok(out.startsWith("src/api.py (file)\n- #1 decision: ") && out.includes("#2 project: "));
  assert.ok(out.includes(`links: touches <- ${A}/api`));
  assert.ok(!out.includes("retired:"));
  assert.equal(g.human.forget(1, "").text, "forgot #1");
  out = g.human.show("src/api.py");
  assert.ok(out.split("retired:\n- ")[1].startsWith("#1 decision: "));
  assert.ok(out.includes("retired ") && out.includes("forgotten by the human"));
  assert.equal(g.human.forget(1, "").text, "#1 is already retired");
  assert.ok(g.human.show("#2").split("\n")[0].startsWith("#2 project: "));
  assert.ok(g.human.show("2").includes("- file src/api.py:1"));
  assert.equal(g.human.show("nope"), "nothing called nope in the memory");
  assert.equal(g.human.show("#9"), "no fact #9");
});

test("test_a_human_forgetting_carries_out_a_waiting_retirement", () => {
  const g = seeded(tmpDir());
  const pending = new Who("developer", { feature: A, gated: true });
  g.agents.remember(pending, {
    text: "LIMIT is now 20",
    kind: "project",
    about: ["src/api.py"],
    source: "read",
    replaces: [2],
  });
  assert.ok(line(g, 2).includes("waiting to be retired"));
  assert.equal(g.human.forget(2, "").text, "forgot #2");
  assert.ok(!line(g, 2).includes("waiting to be retired") && line(g, 2).includes("replaced by #4"));
  assert.deepEqual(q(g, "SELECT confirmed FROM fact WHERE id = 4"), [[1]]);
});

test("test_rm_deletes_a_fact_for_good", () => {
  const g = seeded(tmpDir());
  assert.ok(g.human.rm(1).text === "deleted #1" && g.human.rm(1).text === "no fact #1");
  assert.equal(g.agents.recall(DEV, "rejected"), NOTHING);
});

test("test_the_vault_links_point_at_pages_that_exist", () => {
  const tmp = tmpDir();
  const g = seeded(tmp);
  g.human.forget(2, "gone");
  const vault = path.join(tmp, "vault");
  const n = exportVault(g.human, vault);
  assert.ok(isFile(path.join(vault, "features", `${A}.md`)));
  assert.ok(isFile(path.join(vault, "files/src/api.py.md")));
  assert.ok(isFile(path.join(vault, "topics", "vendor-api.md")));
  const pages = rglob(vault).filter((e) => !e.dir && e.full.endsWith(".md"));
  assert.equal(n, pages.length);
  let links = 0;
  for (const page of pages) {
    const text = readFileSync(page.full, "utf-8");
    for (const m of text.matchAll(/\]\(([^)]+)\)/g)) {
      links += 1;
      assert.ok(isFile(path.resolve(path.dirname(page.full), m[1])), `${page.full} ${m[1]}`);
    }
  }
  assert.ok(links > 0);
  assert.ok(
    readFileSync(path.join(vault, "files/src/api.py.md"), "utf-8").includes(
      "~~[project] LIMIT is 10 per minute~~ (#2, retired ",
    ),
  );
});

test("test_a_crafted_skill_name_is_refused_and_never_leaves_the_vault", () => {
  const tmp = tmpDir();
  const g = seeded(tmp);
  const out = g.agents.remember(DEV, {
    text: "x",
    kind: "reference",
    about: ["skill:../../evil"],
    source: "inferred",
  }).text;
  assert.equal(out, "error: skill names are lowercase-kebab-case");
  g.agents.remember(DEV, {
    text: "uses it",
    kind: "reference",
    about: ["skill:deploy-app"],
    source: "inferred",
  });
  for (const eid of ["skill:../../evil", 'skill:a<b>:"c"']) {
    second(g, (db) =>
      db.prepare("INSERT INTO entity(id, kind, name) VALUES (?, 'skill', 'x')").run(eid),
    );
  }
  const vault = path.join(tmp, "out", "vault");
  exportVault(g.human, vault);
  assert.ok(isFile(path.join(vault, "skills", "deploy-app.md")));
  const allowed = new Set(["skills", "features", "tasks", "files", "src", "topics", A]);
  const out2 = rglob(path.join(tmp, "out"));
  for (const p of out2.filter((e) => !e.dir && e.full.endsWith(".md"))) {
    assert.ok(allowed.has(path.basename(path.dirname(p.full))), p.full);
  }
  assert.ok(!isFile(path.join(tmp, "evil.md")));
  assert.deepEqual(
    readdirSync(tmp).filter((n) => n.endsWith(".md")),
    [],
  );
  const root = path.resolve(vault);
  for (const p of out2) {
    const rel = path.relative(root, path.resolve(p.full));
    assert.ok(!rel.startsWith("..") && !path.isAbsolute(rel), p.full);
  }
});

test("test_erasing_a_replacing_fact_clears_the_retirement_that_named_it", () => {
  const g = seeded(tmpDir());
  g.agents.remember(new Who("developer", { feature: A, gated: true }), {
    text: "LIMIT is 20",
    kind: "project",
    about: ["src/api.py"],
    source: "read",
    replaces: [2],
  });
  assert.equal(g.human.rm(4).text, "deleted #4");
  assert.ok(!line(g, 2).includes("waiting to be retired"));
});

test("test_show_groups_outgoing_and_incoming_links", () => {
  const g = seeded(tmpDir());
  assert.ok(!g.human.show(A).includes(`links: plans -> ${A}/api; <`));
  assert.equal(g.human.show(A).split("\n").at(-1), `links: plans -> ${A}/api`);
  const last = g.human.show(`task:${A}/api`).split("\n").at(-1);
  assert.equal(last, `links: touches -> src/api.py · plans <- ${A}`);
});

function pending(g: Memory, task: string, text = "LIMIT is 10", fid = A): Who {
  const who = new Who("software-engineer", { feature: fid, task, gated: true });
  g.agents.remember(who, { text, kind: "project", about: ["src/api.py"], source: "inferred" });
  return who;
}

test("test_a_features_pending_fact_is_its_own_until_the_gate", () => {
  const g = graph(tmpDir());
  const who = new Who("software-engineer", { feature: A, task: "api", gated: true });
  const out = g.agents.remember(who, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py"],
    source: "inferred",
  }).text;
  assert.ok(out.includes("waiting for the human at the next gate"));
  assert.equal(g.agents.recall(DEV, "", ["src/api.py"]), NOTHING);
  assert.ok(g.agents.recall(who, "", ["src/api.py"]).includes("LIMIT is 10"));
  const text = g.harness.pendingText(A, "api");
  assert.ok(text.startsWith(PENDING_HEAD) && text.includes("+ #1 project:"));
  assert.equal(g.harness.pendingText(A, "ui"), "");
});

test("test_approving_keeps_and_rejecting_drops", () => {
  const g = graph(tmpDir());
  pending(g, "api", "one");
  pending(g, "ui", "two");
  g.harness.settle(A, "api", { approved: true, human: true });
  g.harness.settle(A, "ui", { approved: false, human: true });
  assert.ok(g.agents.recall(DEV, "", ["src/api.py"]).includes("one"));
  assert.ok(!g.agents.recall(DEV, "", ["src/api.py"]).includes("two"));
  assert.deepEqual(q(g, "SELECT state, confirmed FROM fact"), [["kept", 1]]);
  assert.deepEqual(q(g, "SELECT COUNT(*) FROM about WHERE fact = 2"), [[0]]);
});

function asked(g: Memory): Who {
  g.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py"],
    source: "inferred",
  });
  const who = new Who("software-engineer", { feature: A, task: "api", gated: true });
  assert.ok(g.agents.forget(who, 1, "gone").text.includes("will be retired"));
  return who;
}

test("test_a_gate_that_passes_on_its_own_keeps_facts_but_not_retirements", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  asked(g);
  assert.ok(g.harness.pendingText(A, "api").includes("- #1"));
  g.harness.settle(A, "api", { approved: true, human: false });
  assert.ok(line(g, 1).includes("waiting to be retired") && g.harness.pendingText(A, "api") === "");
  assert.deepEqual(g.human.unownedRequests(), [
    'retire #1 "LIMIT is 10": gone (asked by software-engineer)',
  ]);
  assert.ok(g.human.overview().includes("waiting: retire #1"));
  assert.equal(g.human.forget(1, "ok").text, "forgot #1");
  assert.deepEqual(g.human.unownedRequests(), []);

  const g2 = graph(path.join(tmp, "two"));
  asked(g2);
  g2.harness.settle(A, "api", { approved: true, human: false });
  assert.ok(g2.human.keep(1) === "#1 stays" && g2.human.unownedRequests().length === 0);
  assert.equal(g2.human.keep(1), "#1 is not waiting to be retired");
  assert.ok(!line(g2, 1).includes("retired"));
});

test("test_a_human_approval_carries_out_a_retirement_and_a_rejection_drops_it", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  asked(g);
  g.harness.settle(A, "api", { approved: false, human: true });
  assert.ok(!line(g, 1).includes("waiting to be retired"));
  const g2 = graph(path.join(tmp, "two"));
  asked(g2);
  g2.harness.settle(A, "api", { approved: true, human: true });
  assert.ok(line(g2, 1).includes("retired ") && line(g2, 1).includes("gone"));
});

test("test_two_features_cannot_both_retire_a_fact", () => {
  const g = graph(tmpDir());
  asked(g);
  const out = g.agents.forget(
    new Who("software-engineer", { feature: B, gated: true }),
    1,
    "no",
  ).text;
  assert.equal(out, "error: #1 is already waiting to be retired by feature aaaaaaaa");
});

test("test_a_decision_about_another_feature_stays_with_that_feature", () => {
  const g = graph(tmpDir());
  g.harness.feature(A, "Export PDF", "export the report as PDF");
  const out = g.agents.remember(new Who("software-engineer", { feature: B }), {
    text: "PDF export was dropped for the API loop",
    kind: "decision",
    about: [A],
    source: "decided",
  }).text;
  assert.ok(out.startsWith("remembered #1"));
  assert.ok(
    g.agents
      .briefRequest(new Who("software-engineer", { feature: A }), "export PDF")
      .includes("PDF export was dropped"),
  );
  assert.ok(
    !g.agents
      .briefRequest(new Who("software-engineer", { feature: B }), "export PDF")
      .includes("PDF export was dropped"),
  );
});

test("test_a_pending_writer_may_name_a_fact_twice_in_replaces", () => {
  const g = graph(tmpDir());
  const who = pending(g, "api");
  const out = g.agents.remember(who, {
    text: "LIMIT is 20",
    kind: "project",
    about: ["src/api.py"],
    source: "inferred",
    replaces: [1, 1],
  }).text;
  assert.ok(out.startsWith("remembered #2") && !out.includes("error:"));
  assert.equal(g.agents.recall(who, "", ["src/api.py"]).split("LIMIT is").length - 1, 1);
  assert.deepEqual(q(g, "SELECT COUNT(*) FROM fact WHERE id = 1"), [[0]]);
});

test("test_a_task_less_item_goes_with_the_next_gate_of_any_kind", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  const ba = new Who("business-analyst", { feature: A, gated: true });
  g.agents.remember(ba, {
    text: "reports are monthly",
    kind: "project",
    about: ["topic-x"],
    source: "inferred",
  });
  assert.ok(g.harness.pendingText(A, "api").includes("+ #1"));
  g.harness.settle(A, "api", { approved: true, human: true });
  assert.deepEqual(q(g, "SELECT state, confirmed FROM fact")[0], ["kept", 1]);
  const g2 = graph(path.join(tmp, "two"));
  g2.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py"],
    source: "inferred",
  });
  g2.agents.forget(ba, 1, "gone");
  assert.ok(g2.harness.pendingText(A, "api").includes("- #1"));
});

test("test_a_waiting_retirement_the_developer_closes_is_not_waiting_any_more", () => {
  const g = graph(tmpDir());
  asked(g);
  g.harness.settle(A, "api", { approved: true, human: false });
  const out = g.agents.forget(
    new Who("software-engineer", { feature: B, gated: true }),
    1,
    "no",
  ).text;
  assert.equal(out, "error: #1 is already waiting for the human to retire it");
  assert.equal(g.agents.forget(DEV, 1, "wrong").text, "forgot #1");
  assert.ok(
    g.human.unownedRequests().length === 0 && !line(g, 1).includes("waiting to be retired"),
  );
});

test("test_a_steer_the_human_applied_is_a_decision_about_the_file_it_edits", () => {
  const g = graph(tmpDir());
  g.harness.steered("rule", "tests skipped", "never skip tests", "CLAUDE.md");
  const out = g.agents.recall(DEV, "", ["CLAUDE.md"]);
  assert.ok(
    out.includes("the human chose to add this rule: never skip tests (problem: tests skipped)"),
  );
  assert.ok(out.includes("decision:") && out.includes("human"));
});

test("test_saving_a_skill_again_retires_its_earlier_fact", () => {
  const g = graph(tmpDir());
  g.harness.skillSaved("release-notes", "old way", "web:1");
  g.harness.skillSaved("release-notes", "new way", "web:1");
  const live = g.agents.recall(DEV, "", ["skill:release-notes"]);
  assert.ok(live.includes("new way") && !live.includes("old way"));
  const old = g.agents.recall(DEV, "", ["skill:release-notes"], { retired: true });
  assert.ok(old.includes("old way") && old.includes("skill saved again, replaced by #2"));
});

test("test_saving_a_skill_again_leaves_other_facts_about_it", () => {
  const g = graph(tmpDir());
  g.harness.skillSaved("release-notes", "old way", "web:1");
  g.agents.remember(new Who("developer", { chat: "web:1" }), {
    text: "used by the release script",
    kind: "reference",
    about: ["skill:release-notes"],
    source: "inferred",
  });
  g.agents.remember(new Who("software-engineer", { feature: A, gated: true }), {
    text: "needs a changelog",
    kind: "reference",
    about: ["skill:release-notes"],
    source: "inferred",
  });
  g.harness.skillSaved("release-notes", "new way", "web:1");
  const mine = g.agents.recall(new Who("software-engineer", { feature: A, gated: true }), "", [
    "skill:release-notes",
  ]);
  assert.ok(mine.includes("used by the release script") && mine.includes("needs a changelog"));
  assert.ok(mine.includes("new way") && !mine.includes("old way"));
});

function linted(tmp: string): Memory {
  const g = graph(tmp, true);
  const h = new Who("human", { chat: "web:1" });
  g.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py"],
    source: "read",
  }); // 1: goes stale
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  const say = (text: string, kind: string, about: string) =>
    g.agents.remember(h, { text, kind, about: [about], source: "inferred" });
  say("Billing runs nightly", "project", "billing"); // 2
  say("billing runs nightly!", "project", "billing"); // 3: duplicate of 2
  say("PDF is built in a queue", "project", "pdf export"); // 4
  say("PDF fonts are embedded", "project", "pdf exports"); // 5
  say("Vendor allows ten calls a second", "reference", "vendor"); // 6
  second(g, (db) =>
    db.prepare("UPDATE fact SET used_at = ? WHERE id = 6").run(Date.now() / 1000 - 31 * 86400),
  );
  say("Staging is slow on Mondays", "project", "staging"); // 7
  const who = new Who("software-engineer", { feature: A, task: "api", gated: true });
  g.agents.remember(DEV, {
    text: "Cache lives in Redis",
    kind: "project",
    about: ["cache"],
    source: "inferred",
  }); // 8
  g.agents.forget(who, 8, "gone");
  g.harness.settle(A, "api", { approved: true, human: false }); // the gate passed on its own: waits for a human
  mkdirSync(path.join(tmp, "notes"), { recursive: true });
  writeFileSync(path.join(tmp, "notes", "api.md"), "The limit is in `src/api.py`.\n", "utf-8");
  return g;
}

test("test_lint_finds_one_of_each_kind", () => {
  const g = linted(tmpDir());
  const found = g.cleanup
    .lint()
    .map((f) => f.line)
    .join("\n");
  assert.ok(found.includes("stale #1: src/api.py changed since"));
  assert.ok(found.includes("duplicate #2 #3"));
  assert.ok(found.includes("close topics pdf export | pdf exports"));
  assert.ok(found.includes("unused #6"));
  assert.ok(found.includes("waiting #8"));
  assert.ok(found.includes("note api.md mentions src/api.py"));
  assert.ok(!found.includes("duplicate #4") && !found.includes("unused #7"));
});

test("test_lint_says_when_an_entity_is_crowded", () => {
  const g = graph(tmpDir());
  for (let i = 0; i < 16; i++) {
    g.agents.remember(DEV, {
      text: `item${i} ${"xyz".repeat(i)}`,
      kind: "project",
      about: ["big"],
      source: "inferred",
    });
  }
  assert.ok(g.cleanup.lint().some((f) => f.line === "crowded big: 16 kept facts"));
});

test("test_a_clean_graph_has_nothing_to_lint", () => {
  assert.deepEqual(graph(tmpDir()).cleanup.lint(), []);
});

test("test_a_retired_fact_is_not_linted_and_context_shows_live_lines", () => {
  const g = linted(tmpDir());
  g.human.forget(3, "same");
  assert.ok(!g.cleanup.lint().some((f) => f.line.includes("#3")));
  const duplicate = { line: "duplicate #2 #3", facts: [2, 3], entities: [] };
  assert.ok(g.cleanup.context([duplicate]).startsWith("#2 project: Billing runs nightly"));
  assert.ok(!g.cleanup.context([duplicate]).includes("#3"));
});

test("test_proposals_retire_rewrite_and_merge_when_applied", () => {
  const g = linted(tmpDir());
  const shown = g.cleanup.propose([
    { op: "retire", ids: ["#1"], why: "code changed" },
    { op: "rewrite", ids: ["2", "#3"], text: "Billing runs nightly", why: "dup" },
    { op: "merge", ids: ["pdf export", "pdf exports"], why: "same thing" },
    { op: "retire", ids: ["#99"], why: "no such fact" },
    { op: "rewrite", ids: ["#4"], why: "no text" },
    { op: "delete", ids: ["#4"], why: "bad op" },
  ]);
  assert.deepEqual(shown, [
    "1. retire #1: code changed",
    "2. rewrite #2 #3: dup → Billing runs nightly",
    "3. merge pdf export | pdf exports: same thing",
  ]);
  assert.ok(g.cleanup.apply(1).startsWith("applied 1: retire"));
  assert.ok(g.human.show("#1").includes("retired"));
  assert.ok(g.cleanup.apply(2).startsWith("applied 2: rewrite"));
  assert.ok(
    g.human.show("#2").includes("replaced by #9") && g.human.show("#3").includes("replaced by #9"),
  );
  const created = g.agents.recall(DEV, "", ["billing"]);
  assert.ok(created.includes("#9 project: Billing runs nightly"));
  assert.ok(created.includes("human, ") && created.includes("· inferred"));
  assert.ok(g.cleanup.apply(3).startsWith("applied 3: merge"));
  assert.ok(g.agents.recall(DEV, "", ["pdf exports"]).includes("#5 project: PDF fonts"));
  assert.ok(g.agents.recall(DEV, "", ["pdf exports"]).includes("#4 project: PDF is built"));
  assert.ok(g.agents.recall(DEV, "", ["pdf export"]).includes("#4 project: PDF is built"));
  assert.ok(!g.cleanup.lint().some((f) => f.line.includes("close topics")));
  assert.equal(g.cleanup.apply(3), "no proposal #3 (run the memory routine first)");
  assert.equal(g.cleanup.apply(9), "no proposal #9 (run the memory routine first)");
});

test("test_a_new_run_of_proposals_replaces_the_old", () => {
  const g = linted(tmpDir());
  g.cleanup.propose([{ op: "retire", ids: ["#1"], why: "a" }]);
  g.cleanup.propose([{ op: "retire", ids: ["#2"], why: "b" }]);
  assert.equal(g.cleanup.apply(1), "applied 1: retire #2");
  assert.ok(g.cleanup.apply(2).startsWith("no proposal #2"));
});

test("test_propose_never_raises_on_what_a_model_wrote", () => {
  const g = linted(tmpDir());
  const shown = g.cleanup.propose([
    { op: "merge", ids: ["skill:Bad Name", "../x.py"], why: "bad names" },
    "not a dict",
    { op: "retire", ids: "#1", why: "ids is not a list" },
    { op: "retire", ids: ["#1"], why: "code changed" },
  ]);
  assert.deepEqual(shown, ["1. retire #1: code changed"]);
});

test("test_a_graph_is_fresh_only_when_its_file_is_new", () => {
  const tmp = tmpDir();
  assert.ok(new Memory(path.join(tmp, "m.db"), null).fresh);
  assert.ok(!new Memory(path.join(tmp, "m.db"), null).fresh);
  assert.ok(new Memory(":memory:", null).fresh);
});

test("test_names_and_reasons_keep_to_their_caps", () => {
  const g = graph(tmpDir());
  const long = "x".repeat(81);
  assert.equal(
    g.agents.remember(DEV, { text: "t", kind: "project", about: [long], source: "inferred" }).text,
    "error: names in about are at most 80 characters",
  );
  assert.ok(
    g.agents
      .remember(DEV, { text: "t", kind: "project", about: [`skill:${long}`], source: "inferred" })
      .text.startsWith("error: names"),
  );
  assert.ok(
    g.agents
      .remember(DEV, {
        text: "t",
        kind: "project",
        about: ["x".repeat(80)],
        source: "inferred",
      })
      .text.startsWith("remembered"),
  );
  assert.equal(
    g.agents.forget(DEV, 1, "w".repeat(501)).text,
    "error: why is at most 500 characters",
  );
  assert.equal(g.agents.forget(DEV, 1, "w".repeat(500)).text, "forgot #1");
});

test("test_apply_changes_all_of_a_proposal_or_nothing", () => {
  const tmp = tmpDir();
  const g = linted(tmp);
  g.cleanup.propose([{ op: "retire", ids: ["#2", "#3"], why: "dup" }]);
  // the parts over the same file, with the second closing of a fact failing
  const store = new Store(path.join(tmp, "memory.db"));
  const entities = new Entities(store, path.join(tmp, "repo"));
  const facts = new Facts(store, entities);
  const cleanup = new MemoryCleanUp(store, entities, new Notes(store, entities, null), facts);
  const real = facts.humanClose.bind(facts);
  const calls: number[] = [];
  facts.humanClose = (fact, why) => {
    calls.push(fact);
    if (calls.length === 2) throw new Error("boom");
    return real(fact, why);
  };
  assert.throws(() => cleanup.apply(1), /boom/);
  assert.deepEqual(q(g, "SELECT state FROM fact WHERE id IN (2, 3)"), [["kept"], ["kept"]]);
  facts.humanClose = real;
  assert.ok(cleanup.apply(1).startsWith("applied 1"));
});

test("test_a_file_path_keeps_to_its_cap_even_without_a_repo", () => {
  const g = new Memory(path.join(tmpDir(), "server.db"), null);
  const long = `docs/${"x".repeat(256)}.md`;
  assert.equal(
    g.agents.remember(DEV, { text: "t", kind: "project", about: [long], source: "inferred" }).text,
    "error: file paths in about are at most 260 characters",
  );
  assert.ok(
    g.agents
      .remember(DEV, {
        text: "t",
        kind: "project",
        about: [`docs/${"x".repeat(200)}.md`],
        source: "inferred",
      })
      .text.startsWith("remembered"),
  );
});

test("test_context_holds_the_facts_every_lint_line_concerns", () => {
  const g = linted(tmpDir());
  const context = g.cleanup.context(g.cleanup.lint());
  for (const fact of [1, 2, 3, 4, 5, 6, 8]) {
    assert.ok(context.includes(`#${fact} `), `#${fact}`); // ids, close topics, waiting
  }
  assert.ok(!context.includes("#7 "));
  const crowded = {
    line: "crowded pdf export: 16 kept facts",
    facts: [],
    entities: ["topic:pdf export"],
  };
  assert.ok(g.cleanup.context([crowded]).startsWith("#4 "));
  const mention = {
    line: "note api.md mentions src/api.py",
    facts: [],
    entities: ["file:src/api.py"],
  };
  assert.ok(g.cleanup.context([mention]).startsWith("#1 "));
  assert.equal(g.cleanup.context([]), "");
});

test("test_search_finds_a_vietnamese_fact_by_its_words_without_accents", () => {
  const g = graph(tmpDir());
  g.agents.remember(DEV, {
    text: "Phí làm tròn lên tới nghìn đồng",
    kind: "project",
    about: ["billing"],
    source: "inferred",
  });
  assert.ok(g.agents.recall(DEV, "phi lam tron").includes("Phí làm tròn lên tới nghìn đồng"));
});

test("test_a_database_without_the_verdict_column_still_ranks_rejections_first", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  rejected(g, A);
  g.harness.feature(B, "Other");
  g.harness.decided(
    B,
    0,
    { gate: "change", task: null, approved: true, by: "human", reason: "fine" },
    ["src/api.py"],
  ); // written after the rejection, so newest first alone would put it on top
  second(g, (db) => db.exec("ALTER TABLE fact DROP COLUMN verdict")); // as the old code left it
  const reopened = graph(tmp);
  assert.deepEqual(
    q(reopened, "SELECT verdict FROM fact ORDER BY id").map((r) => r[0]),
    ["rejected", "approved"],
  );
  const brief = reopened.agents.briefFiles(DEV, ["src/api.py"]);
  assert.ok(brief.indexOf("rejected: do not call") < brief.indexOf("approved: fine"));
});
