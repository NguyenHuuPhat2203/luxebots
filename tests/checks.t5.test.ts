import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import * as checks from "../src/checks.ts";
import { ValueError } from "../src/compat.ts";
import { ChangeGate, Flow, text } from "../src/flow.ts";
import { tmpDir } from "./helpers.ts";

const NODE = process.execPath.replaceAll("\\", "/");

function toml(repo: string, code: string, auto = false): void {
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  const argv = JSON.stringify([NODE, "-e", code]);
  const text = `auto_approve_change = ${auto}\n[checks.tests]\nrun = ${argv}\n`;
  writeFileSync(path.join(repo, checks.FILE), text, "utf-8");
}

test("test_declared_checks_run_from_the_repo_and_report_how_they_ended", async () => {
  const dir = tmpDir();
  assert.equal(checks.load(dir).commands.size, 0); // nothing declared: nothing runs
  toml(dir, "console.log(require('fs').existsSync('.luxebots')); process.exit(3)");
  const [failed] = await checks.run(dir);
  assert.deepEqual(failed, { name: "tests", ok: false, output: "true" }); // cwd = the repo
  const gone = checks.newChecks({
    commands: new Map([["lint", [["no-such-program-xyz"], 5]]]),
  });
  const [missing] = await checks.run(dir, gone);
  assert.ok(missing.ok === null && missing.output.includes("not found"));
});

const FLOW = '[flows.docs]\nabout = "docs only"\nsteps = ["code", "plan"]\ngates = ["done"]\n';

test("test_flows_are_read_from_the_repos_file_and_must_keep_the_done_gate", () => {
  const dir = tmpDir();
  mkdirSync(path.join(dir, ".luxebots"));
  const file = path.join(dir, checks.FILE);
  writeFileSync(file, FLOW, "utf-8");
  const flow = checks.load(dir).flows.get("docs");
  assert.ok(flow);
  assert.deepEqual([flow.steps, flow.gates], [["plan", "code"], ["done"]]); // in the order they run
  for (const bad of ['steps = ["code"]', 'gates = ["plan"]', 'steps = ["plan", "code", "lint"]']) {
    writeFileSync(file, `[flows.x]\n${bad}\n`, "utf-8");
    assert.throws(
      () => checks.load(dir),
      (e) => e instanceof ValueError && /flow x/.test(e.message),
    );
  }
});

test("test_a_check_that_passed_is_not_run_again_on_the_same_files", async () => {
  const root = tmpDir();
  const runs = path.join(root, "runs.txt"); // outside the repo: counting does not change its files
  const code = `require('fs').appendFileSync(${JSON.stringify(runs.replaceAll("\\", "/"))}, 'x')`;
  const [repo, plain] = [path.join(root, "repo"), path.join(root, "plain")];
  for (const d of [repo, plain]) {
    mkdirSync(d);
    writeFileSync(path.join(d, "a.py"), "x = 1\n", "utf-8");
    toml(d, code);
  }
  execFileSync("git", ["init", "-q", repo]);
  const run = async (where: string) => (await checks.run(where))[0];

  assert.ok(!("reused" in (await run(repo))));
  assert.equal((await run(repo)).reused, true);
  writeFileSync(path.join(repo, "a.py"), "x = 2\n", "utf-8");
  assert.ok(!("reused" in (await run(repo)))); // the files changed: it runs again
  assert.equal(readFileSync(runs, "utf-8"), "xx");
  // Outside git there is no fingerprint: it runs every time.
  assert.ok(!("reused" in (await run(plain))) && !("reused" in (await run(plain))));
  assert.equal(readFileSync(runs, "utf-8"), "xxxx");
  appendFileSync(runs, "");
});

test("checks_reads_the_old_hrstcrew_file_when_there_is_no_luxebots_one", () => {
  const dir = tmpDir();
  mkdirSync(path.join(dir, ".hrstcrew"));
  writeFileSync(path.join(dir, ".hrstcrew", "checks.toml"), '[checks.t]\nrun = "npm test"\n');
  assert.deepEqual(checks.load(dir).commands.get("t"), [["npm", "test"], 300]);
  mkdirSync(path.join(dir, ".luxebots"));
  writeFileSync(path.join(dir, checks.FILE), '[checks.u]\nrun = ["x"]\ntimeout = 5\n');
  assert.deepEqual([...checks.load(dir).commands.keys()], ["u"]);
});

test("checks_load_reads_staging_and_the_change_gate_and_names_a_broken_file", () => {
  const dir = tmpDir();
  mkdirSync(path.join(dir, ".luxebots"));
  const file = path.join(dir, checks.FILE);
  writeFileSync(
    file,
    `auto_approve_change = true\n[staging]\nrun = "npm run dev"\nurl = "http://127.0.0.1:5173"\nenv = { A = 1 }\n[change_gate]\npaths = ["auth/"]\nmax_files = 2\n`,
  );
  const c = checks.load(dir);
  assert.equal(c.auto_approve_change, true);
  assert.deepEqual(c.staging, {
    argv: ["npm", "run", "dev"],
    url: "http://127.0.0.1:5173",
    env: { A: "1" },
    timeout: 60,
  });
  assert.deepEqual(c.change_gate.held(["auth/x.py", "a", "b"]), [
    "touches auth/x.py (auth/)",
    "changes 3 files (more than 2)",
  ]);
  for (const [bad, msg] of [
    ["[checks.t]\ntimeout = 1\n", ".luxebots/checks.toml: checks.t: no run"],
    ["a = \n", ".luxebots/checks.toml: "],
    ["[checks.t]\nrun = ''\n", ".luxebots/checks.toml: empty command"],
    ["[change_gate]\npaths = [1]\n", "change_gate.paths: a list of path patterns"],
    ["[change_gate]\nmax_files = 0\n", "change_gate.max_files: a whole number of files, 1 or more"],
    [
      "[change_gate]\nmax_files = true\n",
      "change_gate.max_files: a whole number of files, 1 or more",
    ],
  ] as const) {
    writeFileSync(file, bad);
    assert.throws(
      () => checks.load(dir),
      (e) => e instanceof ValueError && e.message.includes(msg),
      bad,
    );
  }
});

test("checks_matches_and_text_and_flow_string", () => {
  const held = (file: string, pattern: string) =>
    new ChangeGate([pattern]).held([file]).length === 1;
  assert.ok(held("a\\b\\.env.local", ".env*"));
  assert.ok(held("auth/deep/x.py", "auth/"));
  assert.ok(held("x.py", "**/x.py") && held("d/x.py", "**/x.py"));
  assert.ok(!held("src/auth/x.py", "auth/"));
  assert.equal(
    text([
      { name: "tests", ok: true, output: "fine" },
      { name: "lint", ok: false, output: "a\nb" },
      { name: "x", ok: null, output: "" },
    ]),
    "- tests: passed\n- lint: FAILED\n  a\n  b\n- x: not run",
  );
  assert.equal(
    String(new Flow(["plan", "code"], ["done"], "docs")),
    "plan → code; a human signs at done (docs)",
  );
});

test("checks_a_command_string_is_split_like_a_shell_without_the_shell", () => {
  const dir = tmpDir();
  mkdirSync(path.join(dir, ".luxebots"));
  const file = path.join(dir, checks.FILE);
  const argv = (run: string) => {
    writeFileSync(file, `[checks.t]\nrun = ${JSON.stringify(run)}\n`);
    return checks.load(dir).commands.get("t")?.[0];
  };
  assert.deepEqual(argv('a "b c" \'d e\' f\\ g ""'), ["a", "b c", "d e", "f g", ""]);
  assert.throws(
    () => argv('a "b'),
    (e) => e instanceof ValueError && /No closing quotation/.test(e.message),
  );
});
