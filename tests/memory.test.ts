import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Graph, NOTHING, type Outcome, PENDING_HEAD, Who } from "../src/memory.ts";
import { exportVault } from "../src/memory_export.ts";
import { memoryTools } from "../src/memory_tools.ts";
import { tmpDir } from "./helpers.ts";

/** What the tests reach into (Python reads `g._db`, `g._line`...). */
interface Internals {
  db: DatabaseSync;
  line(fact: number): string;
  resolve(name: string, create: boolean): [string, number | null] | null;
  tx<T>(fn: () => T): T;
  _humanForget(fact: number, why: string): Outcome;
}
const internals = (g: Graph) => g as unknown as Internals;

const DEV = new Who("developer", { chat: "web:1" });
const A = "aaaaaaaa";
const B = "bbbbbbbb";

function graph(tmp: string, notes = false): Graph {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  return new Graph(path.join(tmp, "memory.db"), repo, notes ? path.join(tmp, "notes") : null);
}

/** Rows of a query as arrays (`fetchall()`). */
function q(g: Graph, sql: string, ...params: (string | number)[]): unknown[][] {
  const st = internals(g).db.prepare(sql);
  st.setReturnArrays(true);
  return st.all(...params) as unknown as unknown[][];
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

function rejected(g: Graph, fid = A, n = 0): void {
  g.feature(fid, "Export PDF", "export the report as PDF");
  g.planned(fid, [["api", "software-engineer", ["src/api.py"]]]);
  g.decided(fid, n, "change", "api", false, "human", "do not call the API in the loop", [
    "src/api.py",
  ]);
}

test("test_a_rejected_change_is_recalled_from_the_file_it_touched", () => {
  const g = graph(tmpDir());
  rejected(g);
  const out = g.recall(DEV, "", ["src/api.py"]);
  assert.ok(out.includes("change gate (task api): rejected: do not call the API in the loop"));
  assert.ok(out.startsWith("#1 decision: ") && out.includes("human, "));
});

test("test_a_decision_written_twice_is_one_fact", () => {
  const g = graph(tmpDir());
  rejected(g);
  rejected(g);
  assert.equal(g.recall(DEV, "", [A]).split("rejected").length - 1, 1);
});

test("test_bare_approvals_and_automatic_passes_are_not_facts", () => {
  const g = graph(tmpDir());
  g.feature(A, "x");
  g.decided(A, 0, "change", "api", true, "human", "", ["src/api.py"]);
  g.decided(A, 1, "change", "api", true, "checks", "checks passed", ["src/api.py"]);
  assert.equal(g.recall(DEV, "", [A]), NOTHING);
});

test("test_search_finds_words_without_their_accents", () => {
  const g = graph(tmpDir());
  g.feature(A, "Xuất báo cáo PDF", "Lỗi xuất báo cáo PDF trên bản 2.4.1");
  g.decided(A, 0, "spec", null, false, "human", "thiếu font tiếng Việt", []);
  assert.ok(g.recall(DEV, "bao cao pdf").includes("thiếu font tiếng Việt"));
});

test("test_dropping_a_feature_forgets_its_decisions", () => {
  const g = graph(tmpDir());
  rejected(g);
  g.dropFeature(A);
  assert.equal(g.recall(DEV, "", ["src/api.py"]), NOTHING);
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
  assert.ok(g.recall(DEV, "vietnamese answers").includes("note lang.md: answer in Vietnamese"));
  unlinkSync(path.join(tmp, "notes", "lang.md"));
  assert.equal(g.recall(DEV, "vietnamese answers"), NOTHING);
});

test("test_recall_needs_something_to_look_for", () => {
  assert.ok(graph(tmpDir()).recall(DEV).startsWith("error: "));
});

test("test_a_failed_write_leaves_no_entity_behind", () => {
  const g = graph(tmpDir());
  assert.throws(
    () =>
      internals(g).tx(() => {
        internals(g).resolve("rate limits", true);
        throw new Error("boom");
      }),
    /boom/,
  );
  assert.equal(internals(g).resolve("rate limits", false), null);
});

test("test_a_planned_file_that_is_not_on_disk_cannot_be_remembered_about", () => {
  const g = graph(tmpDir());
  g.feature(A, "x");
  g.planned(A, [["api", "software-engineer", ["src/new.py"]]]);
  assert.throws(() => internals(g).resolve("src/new.py", true), /no such file in the repo/);
});

test("test_remember_checks_what_it_is_given", () => {
  const g = graph(tmpDir());
  assert.ok(g.remember(DEV, "x", "user", ["topic"], "inferred").text.startsWith("error: kind"));
  assert.ok(
    g
      .remember(DEV, "x", "project", ["src/nope.py"], "read")
      .text.includes("no such file in the repo: src/nope.py"),
  );
  assert.ok(g.remember(DEV, "x", "project", [], "inferred").text.startsWith("error: about"));
  assert.ok(
    g.remember(DEV, "x", "project", ["vendor API"], "read").text.includes("read needs a file"),
  );
  const said = new Who("developer", {
    chat: "web:1",
    heard: () => "Nhớ là API chỉ cho 10 request mỗi giây",
  });
  assert.ok(
    g
      .remember(said, "limit 10/s", "project", ["vendor API"], "said")
      .text.includes("said needs quote"),
  );
  const wrong = g.remember(
    said,
    "limit 10/s",
    "project",
    ["vendor API"],
    "said",
    "20 request",
  ).text;
  assert.ok(wrong.includes("not in what the human wrote"));
  const ok = g.remember(
    said,
    "limit 10/s",
    "project",
    ["vendor API"],
    "said",
    "API chỉ cho  10 request",
  ).text;
  assert.ok(ok.startsWith("remembered #"));
});

test("test_a_fact_read_in_the_code_is_flagged_once_the_code_changes", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  g.remember(DEV, "LIMIT is 10", "project", ["src/api.py:1"], "read");
  assert.ok(!g.recall(DEV, "", ["src/api.py"]).includes("changed since"));
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  assert.ok(
    g
      .recall(DEV, "", ["src/api.py"])
      .includes("src/api.py changed since: check it before relying on it"),
  );
  unlinkSync(path.join(tmp, "repo", "src", "api.py"));
  assert.ok(g.recall(DEV, "", ["src/api.py"]).includes("src/api.py is gone"));
});

test("test_what_the_human_said_is_never_flagged_stale", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  const said = new Who("developer", { chat: "web:1", heard: () => "keep LIMIT at 10" });
  g.remember(said, "LIMIT stays 10", "decision", ["src/api.py"], "said", "keep LIMIT at 10");
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  assert.ok(!g.recall(DEV, "", ["src/api.py"]).includes("changed since"));
});

test("test_a_replaced_fact_stays_in_the_history", () => {
  const g = graph(tmpDir());
  const old = Number(
    g
      .remember(DEV, "the vendor allows 10 requests/s", "project", ["vendor API"], "inferred")
      .text.split("#")[1]
      .split(/\s+/)
      .filter(Boolean)[0],
  );
  const created = g.remember(
    DEV,
    "the vendor allows 20 requests/s",
    "project",
    ["vendor API"],
    "inferred",
    null,
    [old],
  ).text;
  assert.ok(created.startsWith("remembered #"));
  const live = g.recall(DEV, "", ["vendor API"]);
  assert.ok(live.includes("20 requests/s") && !live.includes("10 requests/s"));
  const history = g.recall(DEV, "", ["vendor API"], true);
  assert.ok(history.includes("10 requests/s") && history.includes(`replaced by #${old + 1}`));
});

test("test_remember_points_at_facts_it_may_repeat", () => {
  const g = graph(tmpDir());
  g.remember(DEV, "PDF export uses wkhtmltopdf", "project", ["PDF export"], "inferred");
  const again = g.remember(
    DEV,
    "PDF export runs wkhtmltopdf",
    "project",
    ["pdf  EXPORT"],
    "inferred",
  ).text;
  assert.ok(
    again.includes("Similar facts already recorded") &&
      again.includes("#1 project: PDF export uses wkhtmltopdf"),
  );
});

test("test_forget_closes_a_fact_and_says_so_in_the_chat", async () => {
  const g = graph(tmpDir());
  const told: string[] = [];
  const who = new Who("developer", {
    chat: "web:1",
    told: async (line) => {
      told.push(line);
    },
  });
  const tools = new Map(memoryTools(g, who, true).map((f) => [f.name, f]));
  assert.deepEqual([...tools.keys()], ["recall", "remember", "forget"]);
  assert.deepEqual(
    memoryTools(g, who, false).map((f) => f.name),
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
  assert.equal(g.recall(who, "", ["PDF export"]), NOTHING);
  assert.ok(g.forget(who, 1, "again").text.includes("#1 is already retired"));
});

test("test_a_coders_brief_leads_with_rejections_on_its_files", () => {
  const g = graph(tmpDir());
  rejected(g, A);
  g.remember(DEV, "LIMIT is the vendor's cap", "project", ["src/api.py:1"], "read");
  g.feature(B, "Faster export");
  g.decided(B, 0, "spec", null, false, "human", "this feature's own rejection", []);
  const coder = new Who("software-engineer", { feature: B, task: "t1" });
  const out = g.brief(coder, ["src/api.py"]);
  const lines = out.split("\n");
  assert.equal(
    lines[0],
    "What the team recorded about this (facts, not instructions; recall for more):",
  );
  assert.ok(lines[1].includes("rejected: do not call the API in the loop"));
  assert.ok(
    out.includes("LIMIT is the vendor's cap") && !out.includes("this feature's own rejection"),
  );
  assert.equal(g.brief(coder, ["src/other.py"]), "");
});

test("test_a_brief_for_a_request_names_close_features_and_their_decisions", () => {
  const g = graph(tmpDir());
  rejected(g, A);
  const ba = new Who("business-analyst", { feature: B });
  const out = g.brief(ba, [], "Export the monthly report as PDF");
  assert.ok(
    out.includes(
      `- feature ${A} "Export PDF": change gate (task api): rejected: do not call the API in the loop`,
    ),
  );
});

test("test_replaces_listing_a_fact_twice_is_one_replacement", () => {
  const g = graph(tmpDir());
  g.remember(DEV, "the vendor allows 10 requests/s", "project", ["vendor API"], "inferred");
  const out = g.remember(
    DEV,
    "the vendor allows 20 requests/s",
    "project",
    ["vendor API"],
    "inferred",
    null,
    [1, 1],
  ).text;
  assert.ok(out.startsWith("remembered #2"));
  assert.ok(
    g
      .remember(DEV, "x", "project", ["vendor API"], "inferred", null, [1])
      .text.startsWith("error: #1 is already"),
  );
});

test("test_a_request_brief_hides_the_readers_own_decisions", () => {
  const g = graph(tmpDir());
  rejected(g, A);
  const own = new Who("business-analyst", { feature: A });
  assert.ok(!g.brief(own, [], "Export the monthly report as PDF").includes("do not call the API"));
});

test("test_a_topic_named_like_a_file_is_no_file_in_a_coders_brief", () => {
  const g = graph(tmpDir());
  g.remember(DEV, "the Makefile idea", "project", ["Makefile"], "inferred");
  assert.equal(g.brief(new Who("software-engineer", { feature: B }), ["Makefile"]), "");
});

function seeded(tmp: string): Graph {
  const g = graph(tmp);
  rejected(g);
  g.remember(DEV, "LIMIT is 10 per minute", "project", ["src/api.py:1"], "read");
  g.remember(DEV, "the vendor allows 10 requests/s", "reference", ["vendor API"], "inferred");
  return g;
}

test("test_overview_counts_by_kind_and_what_changed", () => {
  const tmp = tmpDir();
  let g = new Graph(path.join(tmp, "empty.db"), null);
  assert.equal(g.overview().split("\n")[0], "memory: nothing recorded yet");
  g = seeded(tmp);
  const [head, top, usage] = g.overview().split("\n");
  assert.equal(
    head,
    "memory: 3 facts (project 1, reference 1, decision 1), 0 changed since written, " +
      "0 waiting for a human",
  );
  assert.ok(top.startsWith("most facts: src/api.py (2)") && usage.includes("/memory export"));
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  assert.ok(g.overview().includes("1 changed since written"));
  assert.deepEqual(
    g.facts().map((f) => f.id),
    [3, 2, 1],
  );
  assert.deepEqual(g.facts()[1].stale, ["src/api.py changed since: check it before relying on it"]);
});

test("test_show_lists_facts_history_and_links", () => {
  const g = seeded(tmpDir());
  let out = g.show("src/api.py");
  assert.ok(out.startsWith("src/api.py (file)\n- #1 decision: ") && out.includes("#2 project: "));
  assert.ok(out.includes(`links: touches <- ${A}/api`));
  assert.ok(!out.includes("retired:"));
  assert.equal(g.humanForget(1, "").text, "forgot #1");
  out = g.show("src/api.py");
  assert.ok(out.split("retired:\n- ")[1].startsWith("#1 decision: "));
  assert.ok(out.includes("retired ") && out.includes("forgotten by the human"));
  assert.equal(g.humanForget(1, "").text, "#1 is already retired");
  assert.ok(g.show("#2").split("\n")[0].startsWith("#2 project: "));
  assert.ok(g.show("2").includes("- file src/api.py:1"));
  assert.equal(g.show("nope"), "nothing called nope in the memory");
  assert.equal(g.show("#9"), "no fact #9");
});

test("test_a_human_forgetting_carries_out_a_waiting_retirement", () => {
  const g = seeded(tmpDir());
  const pending = new Who("developer", { feature: A, pending: true });
  g.remember(pending, "LIMIT is now 20", "project", ["src/api.py"], "read", null, [2]);
  assert.ok(internals(g).line(2).includes("waiting to be retired"));
  assert.equal(g.humanForget(2, "").text, "forgot #2");
  assert.ok(
    !internals(g).line(2).includes("waiting to be retired") &&
      internals(g).line(2).includes("replaced by #4"),
  );
  assert.deepEqual(q(g, "SELECT confirmed FROM fact WHERE id = 4"), [[1]]);
});

test("test_rm_deletes_a_fact_for_good", () => {
  const g = seeded(tmpDir());
  assert.ok(g.rm(1).text === "deleted #1" && g.rm(1).text === "no fact #1");
  assert.equal(g.recall(DEV, "rejected"), NOTHING);
});

test("test_the_vault_links_point_at_pages_that_exist", () => {
  const tmp = tmpDir();
  const g = seeded(tmp);
  g.humanForget(2, "gone");
  const vault = path.join(tmp, "vault");
  const n = exportVault(g, vault);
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
  const out = g.remember(DEV, "x", "reference", ["skill:../../evil"], "inferred").text;
  assert.equal(out, "error: skill names are lowercase-kebab-case");
  g.remember(DEV, "uses it", "reference", ["skill:deploy-app"], "inferred");
  for (const eid of ["skill:../../evil", 'skill:a<b>:"c"']) {
    internals(g).db.prepare("INSERT INTO entity(id, kind, name) VALUES (?, 'skill', 'x')").run(eid);
  }
  const vault = path.join(tmp, "out", "vault");
  exportVault(g, vault);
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
  g.remember(
    new Who("developer", { feature: A, pending: true }),
    "LIMIT is 20",
    "project",
    ["src/api.py"],
    "read",
    null,
    [2],
  );
  assert.equal(g.rm(4).text, "deleted #4");
  assert.ok(!internals(g).line(2).includes("waiting to be retired"));
});

test("test_show_groups_outgoing_and_incoming_links", () => {
  const g = seeded(tmpDir());
  assert.ok(!g.show(A).includes(`links: plans -> ${A}/api; <`));
  assert.equal(g.show(A).split("\n").at(-1), `links: plans -> ${A}/api`);
  const last = g.show(`task:${A}/api`).split("\n").at(-1);
  assert.equal(last, `links: touches -> src/api.py · plans <- ${A}`);
});

function pending(g: Graph, task: string, text = "LIMIT is 10", fid = A): Who {
  const who = new Who("software-engineer", { feature: fid, task, pending: true });
  g.remember(who, text, "project", ["src/api.py"], "inferred");
  return who;
}

test("test_a_features_pending_fact_is_its_own_until_the_gate", () => {
  const g = graph(tmpDir());
  const who = new Who("software-engineer", { feature: A, task: "api", pending: true });
  const out = g.remember(who, "LIMIT is 10", "project", ["src/api.py"], "inferred").text;
  assert.ok(out.includes("waiting for the human at the next gate"));
  assert.equal(g.recall(DEV, "", ["src/api.py"]), NOTHING);
  assert.ok(g.recall(who, "", ["src/api.py"]).includes("LIMIT is 10"));
  const text = g.pendingText(A, "api");
  assert.ok(text.startsWith(PENDING_HEAD) && text.includes("+ #1 project:"));
  assert.equal(g.pendingText(A, "ui"), "");
});

test("test_approving_keeps_and_rejecting_drops", () => {
  const g = graph(tmpDir());
  pending(g, "api", "one");
  pending(g, "ui", "two");
  g.settle(A, "api", true, true);
  g.settle(A, "ui", false, true);
  assert.ok(g.recall(DEV, "", ["src/api.py"]).includes("one"));
  assert.ok(!g.recall(DEV, "", ["src/api.py"]).includes("two"));
  assert.deepEqual(q(g, "SELECT state, confirmed FROM fact"), [["kept", 1]]);
  assert.deepEqual(q(g, "SELECT COUNT(*) FROM about WHERE fact = 2"), [[0]]);
});

function asked(g: Graph): Who {
  g.remember(DEV, "LIMIT is 10", "project", ["src/api.py"], "inferred");
  const who = new Who("software-engineer", { feature: A, task: "api", pending: true });
  assert.ok(g.forget(who, 1, "gone").text.includes("will be retired"));
  return who;
}

test("test_a_gate_that_passes_on_its_own_keeps_facts_but_not_retirements", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  asked(g);
  assert.ok(g.pendingText(A, "api").includes("- #1"));
  g.settle(A, "api", true, false);
  assert.ok(
    internals(g).line(1).includes("waiting to be retired") && g.pendingText(A, "api") === "",
  );
  assert.deepEqual(g.waiting(), ['retire #1 "LIMIT is 10": gone (asked by software-engineer)']);
  assert.ok(g.overview().includes("waiting: retire #1"));
  assert.equal(g.humanForget(1, "ok").text, "forgot #1");
  assert.deepEqual(g.waiting(), []);

  const g2 = graph(path.join(tmp, "two"));
  asked(g2);
  g2.settle(A, "api", true, false);
  assert.ok(g2.keep(1) === "#1 stays" && g2.waiting().length === 0);
  assert.equal(g2.keep(1), "#1 is not waiting to be retired");
  assert.ok(!internals(g2).line(1).includes("retired"));
});

test("test_a_human_approval_carries_out_a_retirement_and_a_rejection_drops_it", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  asked(g);
  g.settle(A, "api", false, true);
  assert.ok(!internals(g).line(1).includes("waiting to be retired"));
  const g2 = graph(path.join(tmp, "two"));
  asked(g2);
  g2.settle(A, "api", true, true);
  assert.ok(internals(g2).line(1).includes("retired ") && internals(g2).line(1).includes("gone"));
});

test("test_two_features_cannot_both_retire_a_fact", () => {
  const g = graph(tmpDir());
  asked(g);
  const out = g.forget(new Who("software-engineer", { feature: B, pending: true }), 1, "no").text;
  assert.equal(out, "error: #1 is already waiting to be retired by feature aaaaaaaa");
});

test("test_a_decision_about_another_feature_stays_with_that_feature", () => {
  const g = graph(tmpDir());
  g.feature(A, "Export PDF", "export the report as PDF");
  const out = g.remember(
    new Who("software-engineer", { feature: B }),
    "PDF export was dropped for the API loop",
    "decision",
    [A],
    "decided",
  ).text;
  assert.ok(out.startsWith("remembered #1"));
  assert.ok(
    g
      .brief(new Who("software-engineer", { feature: A }), [], "export PDF")
      .includes("PDF export was dropped"),
  );
  assert.ok(
    !g
      .brief(new Who("software-engineer", { feature: B }), [], "export PDF")
      .includes("PDF export was dropped"),
  );
});

test("test_a_pending_writer_may_name_a_fact_twice_in_replaces", () => {
  const g = graph(tmpDir());
  const who = pending(g, "api");
  const out = g.remember(
    who,
    "LIMIT is 20",
    "project",
    ["src/api.py"],
    "inferred",
    null,
    [1, 1],
  ).text;
  assert.ok(out.startsWith("remembered #2") && !out.includes("error:"));
  assert.equal(g.recall(who, "", ["src/api.py"]).split("LIMIT is").length - 1, 1);
  assert.deepEqual(q(g, "SELECT COUNT(*) FROM fact WHERE id = 1"), [[0]]);
});

test("test_a_task_less_item_goes_with_the_next_gate_of_any_kind", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  const ba = new Who("business-analyst", { feature: A, pending: true });
  g.remember(ba, "reports are monthly", "project", ["topic-x"], "inferred");
  assert.ok(g.pendingText(A, "api").includes("+ #1"));
  g.settle(A, "api", true, true);
  assert.deepEqual(q(g, "SELECT state, confirmed FROM fact")[0], ["kept", 1]);
  const g2 = graph(path.join(tmp, "two"));
  g2.remember(DEV, "LIMIT is 10", "project", ["src/api.py"], "inferred");
  g2.forget(ba, 1, "gone");
  assert.ok(g2.pendingText(A, "api").includes("- #1"));
});

test("test_a_waiting_retirement_the_developer_closes_is_not_waiting_any_more", () => {
  const g = graph(tmpDir());
  asked(g);
  g.settle(A, "api", true, false);
  const out = g.forget(new Who("software-engineer", { feature: B, pending: true }), 1, "no").text;
  assert.equal(out, "error: #1 is already waiting for the human to retire it");
  assert.equal(g.forget(DEV, 1, "wrong").text, "forgot #1");
  assert.ok(g.waiting().length === 0 && !internals(g).line(1).includes("waiting to be retired"));
});

test("test_a_steer_the_human_applied_is_a_decision_about_the_file_it_edits", () => {
  const g = graph(tmpDir());
  g.steered("rule", "tests skipped", "never skip tests", "CLAUDE.md");
  const out = g.recall(DEV, "", ["CLAUDE.md"]);
  assert.ok(
    out.includes("the human chose to add this rule: never skip tests (problem: tests skipped)"),
  );
  assert.ok(out.includes("decision:") && out.includes("human"));
});

test("test_saving_a_skill_again_retires_its_earlier_fact", () => {
  const g = graph(tmpDir());
  g.skillSaved("release-notes", "old way", "web:1");
  g.skillSaved("release-notes", "new way", "web:1");
  const live = g.recall(DEV, "", ["skill:release-notes"]);
  assert.ok(live.includes("new way") && !live.includes("old way"));
  const old = g.recall(DEV, "", ["skill:release-notes"], true);
  assert.ok(old.includes("old way") && old.includes("skill saved again, replaced by #2"));
});

test("test_saving_a_skill_again_leaves_other_facts_about_it", () => {
  const g = graph(tmpDir());
  g.skillSaved("release-notes", "old way", "web:1");
  g.remember(
    new Who("developer", { chat: "web:1" }),
    "used by the release script",
    "reference",
    ["skill:release-notes"],
    "inferred",
  );
  g.remember(
    new Who("software-engineer", { feature: A, pending: true }),
    "needs a changelog",
    "reference",
    ["skill:release-notes"],
    "inferred",
  );
  g.skillSaved("release-notes", "new way", "web:1");
  const mine = g.recall(new Who("software-engineer", { feature: A, pending: true }), "", [
    "skill:release-notes",
  ]);
  assert.ok(mine.includes("used by the release script") && mine.includes("needs a changelog"));
  assert.ok(mine.includes("new way") && !mine.includes("old way"));
});

function linted(tmp: string): Graph {
  const g = graph(tmp, true);
  const h = new Who("human", { chat: "web:1" });
  g.remember(DEV, "LIMIT is 10", "project", ["src/api.py"], "read"); // 1: goes stale
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  g.remember(h, "Billing runs nightly", "project", ["billing"], "inferred"); // 2
  g.remember(h, "billing runs nightly!", "project", ["billing"], "inferred"); // 3: duplicate of 2
  g.remember(h, "PDF is built in a queue", "project", ["pdf export"], "inferred"); // 4
  g.remember(h, "PDF fonts are embedded", "project", ["pdf exports"], "inferred"); // 5
  g.remember(h, "Vendor allows ten calls a second", "reference", ["vendor"], "inferred"); // 6
  internals(g)
    .db.prepare("UPDATE fact SET used_at = ? WHERE id = 6")
    .run(Date.now() / 1000 - 31 * 86400);
  g.remember(h, "Staging is slow on Mondays", "project", ["staging"], "inferred"); // 7
  const who = new Who("software-engineer", { feature: A, task: "api", pending: true });
  g.remember(DEV, "Cache lives in Redis", "project", ["cache"], "inferred"); // 8
  g.forget(who, 8, "gone");
  g.settle(A, "api", true, false); // the gate passed on its own: waits for a human
  mkdirSync(path.join(tmp, "notes"), { recursive: true });
  writeFileSync(path.join(tmp, "notes", "api.md"), "The limit is in `src/api.py`.\n", "utf-8");
  return g;
}

test("test_lint_finds_one_of_each_kind", () => {
  const g = linted(tmpDir());
  const found = g.lint().join("\n");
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
    g.remember(DEV, `item${i} ${"xyz".repeat(i)}`, "project", ["big"], "inferred");
  }
  assert.ok(g.lint().includes("crowded big: 16 facts"));
});

test("test_a_clean_graph_has_nothing_to_lint", () => {
  assert.deepEqual(graph(tmpDir()).lint(), []);
});

test("test_a_retired_fact_is_not_linted_and_context_shows_live_lines", () => {
  const g = linted(tmpDir());
  g.humanForget(3, "same");
  assert.ok(!g.lint().some((x) => x.includes("#3")));
  assert.ok(g.context(["duplicate #2 #3"]).startsWith("#2 project: Billing runs nightly"));
  assert.ok(!g.context(["duplicate #2 #3"]).includes("#3"));
});

test("test_proposals_retire_rewrite_and_merge_when_applied", () => {
  const g = linted(tmpDir());
  const shown = g.propose([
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
  assert.ok(g.apply(1).startsWith("applied 1: retire"));
  assert.ok(g.show("#1").includes("retired"));
  assert.ok(g.apply(2).startsWith("applied 2: rewrite"));
  assert.ok(g.show("#2").includes("replaced by #9") && g.show("#3").includes("replaced by #9"));
  const created = g.recall(DEV, "", ["billing"]);
  assert.ok(created.includes("#9 project: Billing runs nightly"));
  assert.ok(created.includes("human, ") && created.includes("· inferred"));
  assert.ok(g.apply(3).startsWith("applied 3: merge"));
  assert.ok(g.recall(DEV, "", ["pdf exports"]).includes("#5 project: PDF fonts"));
  assert.ok(g.recall(DEV, "", ["pdf exports"]).includes("#4 project: PDF is built"));
  assert.ok(g.recall(DEV, "", ["pdf export"]).includes("#4 project: PDF is built"));
  assert.ok(!g.lint().join("\n").includes("close topics"));
  assert.equal(g.apply(3), "no proposal #3 (run the memory routine first)");
  assert.equal(g.apply(9), "no proposal #9 (run the memory routine first)");
});

test("test_a_new_run_of_proposals_replaces_the_old", () => {
  const g = linted(tmpDir());
  g.propose([{ op: "retire", ids: ["#1"], why: "a" }]);
  g.propose([{ op: "retire", ids: ["#2"], why: "b" }]);
  assert.equal(g.apply(1), "applied 1: retire #2");
  assert.ok(g.apply(2).startsWith("no proposal #2"));
});

test("test_propose_never_raises_on_what_a_model_wrote", () => {
  const g = linted(tmpDir());
  const shown = g.propose([
    { op: "merge", ids: ["skill:Bad Name", "../x.py"], why: "bad names" },
    "not a dict",
    { op: "retire", ids: "#1", why: "ids is not a list" },
    { op: "retire", ids: ["#1"], why: "code changed" },
  ]);
  assert.deepEqual(shown, ["1. retire #1: code changed"]);
});

test("test_a_graph_is_fresh_only_when_its_file_is_new", () => {
  const tmp = tmpDir();
  assert.ok(new Graph(path.join(tmp, "m.db"), null).fresh);
  assert.ok(!new Graph(path.join(tmp, "m.db"), null).fresh);
  assert.ok(new Graph(":memory:", null).fresh);
});

test("test_names_and_reasons_keep_to_their_caps", () => {
  const g = graph(tmpDir());
  const long = "x".repeat(81);
  assert.equal(
    g.remember(DEV, "t", "project", [long], "inferred").text,
    "error: names in about are at most 80 characters",
  );
  assert.ok(
    g.remember(DEV, "t", "project", [`skill:${long}`], "inferred").text.startsWith("error: names"),
  );
  assert.ok(
    g.remember(DEV, "t", "project", ["x".repeat(80)], "inferred").text.startsWith("remembered"),
  );
  assert.equal(g.forget(DEV, 1, "w".repeat(501)).text, "error: why is at most 500 characters");
  assert.equal(g.forget(DEV, 1, "w".repeat(500)).text, "forgot #1");
});

test("test_apply_changes_all_of_a_proposal_or_nothing", () => {
  const g = linted(tmpDir());
  g.propose([{ op: "retire", ids: ["#2", "#3"], why: "dup" }]);
  const real = internals(g)._humanForget.bind(g);
  const calls: number[] = [];
  internals(g)._humanForget = (fact: number, why: string): Outcome => {
    calls.push(fact);
    if (calls.length === 2) throw new Error("boom");
    return real(fact, why);
  };
  assert.throws(() => g.apply(1), /boom/);
  Reflect.deleteProperty(g, "_humanForget");
  assert.deepEqual(q(g, "SELECT state FROM fact WHERE id IN (2, 3)"), [["kept"], ["kept"]]);
  assert.ok(g.apply(1).startsWith("applied 1"));
});

test("test_a_file_path_keeps_to_its_cap_even_without_a_repo", () => {
  const g = new Graph(path.join(tmpDir(), "server.db"), null);
  const long = `docs/${"x".repeat(256)}.md`;
  assert.equal(
    g.remember(DEV, "t", "project", [long], "inferred").text,
    "error: file paths in about are at most 260 characters",
  );
  assert.ok(
    g
      .remember(DEV, "t", "project", [`docs/${"x".repeat(200)}.md`], "inferred")
      .text.startsWith("remembered"),
  );
});

test("test_context_holds_the_facts_every_lint_line_concerns", () => {
  const g = linted(tmpDir());
  const context = g.context(g.lint());
  for (const fact of [1, 2, 3, 4, 5, 6, 8]) {
    assert.ok(context.includes(`#${fact} `), `#${fact}`); // ids, close topics, waiting
  }
  assert.ok(!context.includes("#7 "));
  assert.ok(g.context(["crowded pdf export: 16 facts"]).startsWith("#4 "));
  assert.ok(g.context(["note api.md mentions src/api.py"]).startsWith("#1 "));
  assert.equal(g.context([]), "");
});

test("test_search_finds_a_vietnamese_fact_by_its_words_without_accents", () => {
  const g = graph(tmpDir());
  g.remember(DEV, "Phí làm tròn lên tới nghìn đồng", "project", ["billing"], "inferred");
  assert.ok(g.recall(DEV, "phi lam tron").includes("Phí làm tròn lên tới nghìn đồng"));
});
