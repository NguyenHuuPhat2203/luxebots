import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { CheckResult } from "../src/core/flow.ts";
import { CHECKS_FILE, checksText, Flow, HoldRules } from "../src/core/flow.ts";
import * as checks from "../src/repo/checks.ts";
import { fingerprint, workingTreeId } from "../src/repo/repo.ts";
import { isAbort } from "../src/std/aio.ts";
import { InvalidValueError } from "../src/std/errors.ts";
import { temporaryFolder } from "./support/helpers.ts";

const NODE = process.execPath.replaceAll("\\", "/");

function toml(repo: string, code: string, auto = false): void {
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  const argv = JSON.stringify([NODE, "-e", code]);
  const text = `auto_approve_change = ${auto}\n[checks.tests]\nrun = ${argv}\n`;
  writeFileSync(path.join(repo, CHECKS_FILE), text, "utf-8");
}

async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  await new Promise((ok) => server.close(ok));
  return port;
}

const answers = (url: string): Promise<boolean> =>
  fetch(url).then(
    async (res) => {
      await res.body?.cancel();
      return true;
    },
    () => false,
  );

async function within(timeoutMs: number, until: () => boolean): Promise<boolean> {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await delay(50))
    if (until()) return true;
  return until();
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const declaredIn = (folder: string): checks.Checks =>
  checks.load(folder, { refusal: checks.NEVER_REFUSED });

test("test_declared_checks_run_from_the_repo_report_how_they_ended_and_a_passed_one_is_not_run_again_on_the_same_files", async () => {
  {
    const dir = temporaryFolder();
    assert.equal(
      checks.load(dir, { refusal: checks.NEVER_REFUSED }).commands.size,
      0,
      "nothing declared: nothing runs",
    );
    toml(dir, "console.log(require('fs').existsSync('.luxebots')); process.exit(3)");
    const [failed] = await checks.runChecks(dir, { declared: declaredIn(dir) });
    assert.deepEqual(failed, { name: "tests", ok: false, output: "true" }, "cwd = the repo");
    const gone = checks.newChecks({
      commands: new Map([["lint", { argv: ["no-such-program-xyz"], timeoutS: 5, newOnly: false }]]),
    });
    const [missing] = await checks.runChecks(dir, { declared: gone });
    assert.ok(missing.ok === null && missing.output.includes("not found"));
  }
  {
    const root = temporaryFolder();
    const runs = path.join(root, "runs.txt");
    const code = `require('fs').appendFileSync(${JSON.stringify(runs.replaceAll("\\", "/"))}, 'x')`;
    const [repo, plain] = [path.join(root, "repo"), path.join(root, "plain")];
    for (const folder of [repo, plain]) {
      mkdirSync(folder);
      writeFileSync(path.join(folder, "a.py"), "x = 1\n", "utf-8");
      toml(folder, code);
    }
    execFileSync("git", ["init", "-q", repo]);
    const run = async (where: string): Promise<CheckResult> =>
      (await checks.runChecks(where, { declared: declaredIn(where) }))[0];

    assert.ok(!("reused" in (await run(repo))));
    assert.equal((await run(repo)).reused, true);
    writeFileSync(path.join(repo, "a.py"), "x = 2\n", "utf-8");
    assert.ok(!("reused" in (await run(repo))), "the files changed: it runs again");
    assert.equal(readFileSync(runs, "utf-8"), "xx");
    const before = await fingerprint(repo);
    const [given] = await checks.runChecks(repo, {
      declared: declaredIn(repo),
      before: { value: before, takenAtMs: performance.now() },
    });
    assert.equal(given.reused, true, "the caller's fingerprint finds the earlier pass");
    assert.ok(
      !("reused" in (await run(plain))) && !("reused" in (await run(plain))),
      "Outside git there is no fingerprint: it runs every time.",
    );
    assert.equal(readFileSync(runs, "utf-8"), "xxxx");
    appendFileSync(runs, "");
  }
});

const FLOW = '[flows.docs]\nabout = "docs only"\nsteps = ["code", "plan"]\ngates = ["done"]\n';

test("test_the_checks_file_is_read_into_flows_checks_staging_change_gate_and_git_and_a_broken_one_is_named", () => {
  {
    const dir = temporaryFolder();
    mkdirSync(path.join(dir, ".luxebots"));
    const file = path.join(dir, CHECKS_FILE);
    writeFileSync(file, FLOW, "utf-8");
    const flow = checks.load(dir, { refusal: checks.NEVER_REFUSED }).flows.get("docs");
    assert.ok(flow);
    assert.deepEqual(
      [flow.steps, flow.gates],
      [["plan", "code"], ["done"]],
      "in the order they run",
    );
    for (const bad of [
      'steps = ["code"]',
      'gates = ["plan"]',
      'steps = ["plan", "code", "lint"]',
    ]) {
      writeFileSync(file, `[flows.x]\n${bad}\n`, "utf-8");
      assert.throws(
        () => checks.load(dir, { refusal: checks.NEVER_REFUSED }),
        (e) => e instanceof InvalidValueError && /flow x/.test(e.message),
      );
    }
  }
  {
    const dir = temporaryFolder();
    mkdirSync(path.join(dir, ".luxebots"));
    writeFileSync(path.join(dir, CHECKS_FILE), '[checks.u]\nrun = ["x"]\ntimeout = 5\n');
    assert.deepEqual(
      [...checks.load(dir, { refusal: checks.NEVER_REFUSED }).commands.keys()],
      ["u"],
    );
  }
  {
    const dir = temporaryFolder();
    mkdirSync(path.join(dir, ".luxebots"));
    const file = path.join(dir, CHECKS_FILE);
    writeFileSync(
      file,
      `auto_approve_change = true\n[staging]\nrun = "npm run dev"\nurl = "http://127.0.0.1:5173"\nenv = { A = 1 }\n[change_gate]\npaths = ["auth/"]\nmax_files = 2\n`,
    );
    const declared = checks.load(dir, { refusal: checks.NEVER_REFUSED });
    assert.equal(declared.autoApproveChange, true);
    assert.deepEqual(declared.staging, {
      argv: ["npm", "run", "dev"],
      url: "http://127.0.0.1:5173",
      env: { A: "1" },
      timeoutS: 60,
    });
    assert.deepEqual(declared.holdRules.reasonsToHold(["auth/x.py", "a", "b"]), [
      "touches auth/x.py (auth/)",
      "changes 3 files (more than 2)",
    ]);
    for (const [bad, msg] of [
      ["[checks.t]\ntimeout = 1\n", ".luxebots/checks.toml: checks.t: no run"],
      ["a = \n", ".luxebots/checks.toml: "],
      ["[checks.t]\nrun = ''\n", ".luxebots/checks.toml: empty command"],
      ["[change_gate]\npaths = [1]\n", "change_gate.paths: a list of path patterns"],
      [
        "[change_gate]\nmax_files = 0\n",
        "change_gate.max_files: a whole number of files, 1 or more",
      ],
      [
        "[change_gate]\nmax_files = true\n",
        "change_gate.max_files: a whole number of files, 1 or more",
      ],
    ] as const) {
      writeFileSync(file, bad);
      assert.throws(
        () => checks.load(dir, { refusal: checks.NEVER_REFUSED }),
        (e) => e instanceof InvalidValueError && e.message.includes(msg),
        bad,
      );
    }
  }
  {
    const held = (file: string, pattern: string): boolean =>
      new HoldRules([pattern]).reasonsToHold([file]).length === 1;
    assert.ok(held("a\\b\\.env.local", ".env*"));
    assert.ok(held("auth/deep/x.py", "auth/"));
    assert.ok(held("x.py", "**/x.py") && held("d/x.py", "**/x.py"));
    assert.ok(!held("src/auth/x.py", "auth/"));
    assert.equal(
      checksText([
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
  }
  {
    const dir = temporaryFolder();
    mkdirSync(path.join(dir, ".luxebots"));
    const file = path.join(dir, CHECKS_FILE);
    const argv = (run: string): string[] | undefined => {
      writeFileSync(file, `[checks.t]\nrun = ${JSON.stringify(run)}\n`);
      return checks.load(dir, { refusal: checks.NEVER_REFUSED }).commands.get("t")?.argv;
    };
    assert.deepEqual(argv('a "b c" \'d e\' f\\ g ""'), ["a", "b c", "d e", "f g", ""]);
    assert.throws(
      () => argv('a "b'),
      (e) => e instanceof InvalidValueError && /No closing quotation/.test(e.message),
    );
  }
  {
    const dir = temporaryFolder();
    mkdirSync(path.join(dir, ".luxebots"));
    const file = path.join(dir, CHECKS_FILE);
    for (const [bad, msg] of [
      ["[checks.tests]\ntimeout = 5\n", "checks.tests: no run"],
      ['[staging]\nurl = "http://x"\n', "staging: no run"],
      ['[staging]\nrun = "x"\n', "staging: no url"],
      [
        '[checks.tests]\nrun = "x"\ntimeout = "5"\n',
        'checks.tests.timeout: a number of seconds, not "5"',
      ],
      [
        '[staging]\nrun = "x"\nurl = "http://x"\ntimeout = true\n',
        "staging.timeout: a number of seconds, not true",
      ],
    ] as const) {
      writeFileSync(file, bad);
      assert.throws(
        () => checks.load(dir, { refusal: checks.NEVER_REFUSED }),
        (e) => e instanceof InvalidValueError && e.message === `${CHECKS_FILE}: ${msg}`,
        bad,
      );
    }
  }
  {
    const dir = temporaryFolder();
    mkdirSync(path.join(dir, ".luxebots"));
    writeFileSync(path.join(dir, CHECKS_FILE), '[change_gate]\npaths = ["[z-a].py"]\n', "utf-8");
    assert.throws(
      () => checks.load(dir, { refusal: checks.NEVER_REFUSED }),
      (e) =>
        e instanceof InvalidValueError &&
        e.message.includes('change_gate.paths: bad pattern "[z-a].py"'),
    );
  }
  {
    const dir = temporaryFolder();
    assert.equal(checks.load(dir, { refusal: checks.NEVER_REFUSED }).git, null);

    mkdirSync(path.join(dir, ".luxebots"));
    const file = path.join(dir, CHECKS_FILE);

    writeFileSync(
      file,
      `[git]\nbase = "develop"\nremote = "upstream"\ndraft = true\nlabels = ["luxebots", "auto"]\nsetup = ["npm", "ci"]\nsetup_timeout = 120\n`,
      "utf-8",
    );
    assert.deepEqual(
      checks.load(dir, { refusal: checks.NEVER_REFUSED }).git,
      {
        base: "develop",
        remote: "upstream",
        draft: true,
        labels: ["luxebots", "auto"],
        setup: ["npm", "ci"],
        setupTimeoutS: 120,
      },
      "Full [git] section",
    );

    writeFileSync(file, `[git]\nbase = "main"\n`, "utf-8");
    assert.deepEqual(
      checks.load(dir, { refusal: checks.NEVER_REFUSED }).git,
      {
        base: "main",
        remote: "origin",
        draft: false,
        labels: [],
        setup: null,
        setupTimeoutS: 300,
      },
      "Partial [git] section uses defaults",
    );

    for (const [bad, msg] of [
      ['[git]\ndraft = "yes"\n', ".luxebots/checks.toml: git.draft"],
      ["[git]\nlabels = [1]\n", ".luxebots/checks.toml: git.labels"],
      ["[git]\nsetup_timeout = 0\n", ".luxebots/checks.toml: git.setup_timeout"],
      ['[git]\nbase = ""\n', ".luxebots/checks.toml: git.base"],
      ['[git]\nbase = "--exec=evil"\n', ".luxebots/checks.toml: git.base"],
      ['[git]\nbase = "a//b"\n', ".luxebots/checks.toml: git.base"],
      ['[git]\nbase = "x.lock"\n', ".luxebots/checks.toml: git.base"],
      ['[git]\nbase = "x/"\n', ".luxebots/checks.toml: git.base"],
      ['[git]\nremote = ""\n', ".luxebots/checks.toml: git.remote"],
      ['[git]\nremote = "--upload-pack=evil"\n', ".luxebots/checks.toml: git.remote"],
    ] as const) {
      writeFileSync(file, bad, "utf-8");
      assert.throws(
        () => checks.load(dir, { refusal: checks.NEVER_REFUSED }),
        (e) => e instanceof InvalidValueError && e.message.includes(msg),
        bad,
      );
    }
  }
});

test("test_the_repos_app_runs_for_as_long_as_the_block_and_no_longer_and_an_abort_while_it_starts_stops_it", async () => {
  {
    const dir = temporaryFolder();
    const port = await freePort();
    const free = `http://127.0.0.1:${port}`;
    const script = `require('http').createServer((q, r) => r.end('hi')).listen(${port}, '127.0.0.1')`;
    mkdirSync(path.join(dir, ".luxebots"));
    writeFileSync(
      path.join(dir, CHECKS_FILE),
      `[staging]\nrun = ${JSON.stringify([NODE, "-e", script])}\nurl = "${free}"\nenv = { MODE = "test" }\n`,
    );
    const stage = checks.load(dir, { refusal: checks.NEVER_REFUSED }).staging;
    assert.ok(stage && stage.env.MODE === "test" && Object.keys(stage.env).length === 1);
    assert.equal(stage.timeoutS, 60);

    await checks.serve(dir, stage, async () => {
      assert.ok(await answers(free));
      await assert.rejects(
        checks.serve(dir, stage, async () => {}),
        (e) => e instanceof checks.StagingError && /already answers/.test(e.message),
      );
    });
    assert.ok(!(await answers(free)));
    const dies: checks.Staging = {
      argv: [NODE, "-e", "console.log('no such module'); process.exit(3)"],
      url: free,
      env: {},
      timeoutS: 60,
    };
    await assert.rejects(
      checks.serve(dir, dies, async () => {}),
      (e) =>
        e instanceof checks.StagingError && /exited with code 3: no such module/.test(e.message),
    );
  }
  {
    const dir = temporaryFolder();
    const pidFile = path.join(dir, "pid");
    const script = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`;
    const stage: checks.Staging = {
      argv: [NODE, "-e", script],
      url: `http://127.0.0.1:${await freePort()}`,
      env: {},
      timeoutS: 60,
    };
    const controller = new AbortController();
    const served = checks.serve(dir, stage, async () => {}, { signal: controller.signal });
    const verdict = served.then(
      () => "resolved",
      (e) => (isAbort(e) ? "aborted" : `rejected: ${e}`),
    );
    assert.ok(
      await within(10_000, () => existsSync(pidFile) && readFileSync(pidFile, "utf-8") !== ""),
    );
    const pid = Number(readFileSync(pidFile, "utf-8"));
    controller.abort();
    const stopTimer = new AbortController();
    const waited = await Promise.race([
      verdict,
      delay(20_000, "still waiting", { signal: stopTimer.signal }),
    ]).finally(() => stopTimer.abort());
    assert.equal(
      waited,
      "aborted",
      "The boot timeout is 60 s: a serve that ignored the signal would still be waiting after 20 s.",
    );
    assert.ok(await within(15_000, () => !alive(pid)), "the app is still running");
  }
});

const TSC_LINE = "src/a.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.";

test("test_findings_are_the_lines_with_a_position_keyed_without_it", () => {
  const SHAPES: [string, string][] = [
    [TSC_LINE, "src/a.ts: error TS2322: Type 'string' is not assignable to type 'number'."],
    [
      "pkg/a.py:12: error: Incompatible types  [assignment]",
      "pkg/a.py: error: Incompatible types [assignment]",
    ],
    [
      "pkg/a.py:12:5: F401 [*] `os` imported but unused",
      "pkg/a.py: F401 [*] `os` imported but unused",
    ],
    [
      '/repo/pkg/a.py\n  /repo/pkg/a.py:12:5 - error: "x" is not defined (reportUndefinedVariable)',
      '/repo/pkg/a.py\n/repo/pkg/a.py - error: "x" is not defined (reportUndefinedVariable)',
    ],
    [
      "/repo/src/a.js\n  12:5  error  'x' is defined but never used  no-unused-vars",
      "/repo/src/a.js\nerror 'x' is defined but never used no-unused-vars",
    ],
  ];
  for (const [output, key] of SHAPES) {
    assert.deepEqual(checks.findingsOf(output), [{ key, line: output.split("\n").at(-1) }], output);
  }
  assert.deepEqual(checks.findingsOf("Found 3 errors in 2 files.\n\n1 error, 0 warnings\n"), []);
});

test("test_new_findings_are_the_multiset_difference_by_key_in_the_order_they_came", () => {
  const found = (...keys: string[]): checks.Finding[] =>
    keys.map((key, index) => ({ key, line: `${key}:${index}` }));
  const CASES: [string[], string[], string[]][] = [
    [["a"], ["a"], []],
    [["a"], ["a", "a"], ["a:1"]],
    [["a", "a"], ["a"], []],
    [["a"], ["c", "a", "b"], ["c:0", "b:2"]],
    [[], ["b", "a"], ["b:0", "a:1"]],
  ];
  for (const [before, after, fresh] of CASES) {
    assert.deepEqual(
      checks.newFindings(found(...before), found(...after)).map(({ line }) => line),
      fresh,
    );
  }
});

test("test_a_new_only_check_reports_what_is_new_since_the_run_on_the_trees_the_change_started_from", async () => {
  const repo = temporaryFolder();
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(
    path.join(repo, "checker.js"),
    `const lines = require("fs").readFileSync("errors.txt", "utf-8").split("\\n").filter(Boolean);
for (const line of lines) { const [at, message] = line.split(" "); console.log("a.ts(" + at + ",1): error TS1: " + message); }
process.exit(lines.length > 0 ? 1 : 0);`,
  );
  mkdirSync(path.join(repo, ".luxebots"));
  const table = `[checks.types]\nrun = ${JSON.stringify([NODE, "checker.js"])}\nnew_only = true\n`;
  writeFileSync(path.join(repo, CHECKS_FILE), table);
  const run = async (errors: string, since?: string | null): Promise<CheckResult> => {
    writeFileSync(path.join(repo, "errors.txt"), errors);
    return (await checks.runChecks(repo, { declared: declaredIn(repo), since }))[0];
  };

  const first = await run("3 old\n");
  assert.equal(first.ok, false);
  assert.match(
    first.output,
    /^no earlier run on these same files[^\n]*\na\.ts\(3,1\): error TS1: old$/,
  );
  const start = await workingTreeId(repo);
  const more = await run("3 old\n9 added\n", start);
  assert.deepEqual(
    [more.ok, more.output],
    [false, "a.ts(9,1): error TS1: added\n(older findings, not listed: 1)"],
  );
  const moved = await run("7 old\n", start);
  assert.deepEqual([moved.ok, moved.output], [true, "no new findings (older ones, not listed: 1)"]);
  const further = await run("7 old\n8 added\n", start);
  assert.equal(further.output, more.output.replace("(9,", "(8,"), "pinned to the start");
  const clean = await run("", start);
  assert.equal(clean.ok, true);
});

test("test_the_checks_proposed_for_a_folder_are_those_it_has_installed_and_load_as_new_only", () => {
  const repo = temporaryFolder();
  const put = (name: string, text = ""): void => {
    mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    writeFileSync(path.join(repo, name), text);
  };
  assert.equal(checks.proposed(repo), null);
  assert.equal(checks.suggested(repo), null, "a folder of no known kind");
  put("tsconfig.json", '{"references": []}');
  assert.match(checks.suggested(repo) ?? "", /typescript package/);
  put("node_modules/.bin/tsc");
  put("requirements.txt");
  assert.match(checks.suggested(repo) ?? "", /^no checker .* have ruff \(lint\)/);
  put(".venv/bin/mypy");
  assert.equal(checks.proposed(repo), null, "neither marker holds");
  put("tsconfig.json", "{}");
  put("pyproject.toml", "[tool.mypy]\n");
  put("venv/Scripts/pyright.exe");
  put(".venv/Scripts/ruff.exe");
  const declared = checks.parseChecks(checks.proposed(repo) ?? "");
  assert.deepEqual(
    [...declared.commands].map(([name, { argv, newOnly }]) => [name, argv.join(" "), newOnly]),
    [
      ["tsc", "node_modules/.bin/tsc --noEmit --pretty false", true],
      ["pyright", "venv/Scripts/pyright", true],
      ["mypy", ".venv/bin/mypy .", true],
      ["ruff", ".venv/Scripts/ruff check --no-fix --output-format concise .", true],
    ],
  );
  put(CHECKS_FILE, '[checks.types]\nrun = "tsc"\nnew_only = "yes"\n');
  assert.throws(() => declaredIn(repo), /checks\.types\.new_only: true or false, not "yes"/);
});
