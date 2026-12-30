import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  newTraceEvent,
  Role,
  type TraceListener,
} from "../src/core/domain.ts";
import { signals } from "../src/core/flow.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import { EventKind, Gate, newEvent } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { TaskUndo } from "../src/repo/undo.ts";
import { InvalidValueError } from "../src/std/compat.ts";
import type { FileDiff } from "../src/std/difflib.ts";
import { lobbyDependencies, temporaryFolder } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const write = (file: string, text: string): void => writeFileSync(file, text, "utf-8");
const read = (file: string): string => readFileSync(file, "utf-8");

const SPEC = {
  title: "Export",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const TASK = {
  id: "api",
  role: "software-engineer",
  instruction: "api",
  dependsOn: [],
  files: ["api.py"],
};
const CHANGE = { status: "changed", summary: "done" };

const result = (sessionId: string, structured: unknown): BrainResult =>
  newBrainResult({ sessionId, text: "", structured });

test("test_a_long_table_written_again_is_compared_without_matching_every_line", () => {
  const dir = temporaryFolder();
  const row = (i: number): string => `${i % 365},shop${i % 7},${(i * 37) % 1000}`;
  const rows = Array.from({ length: 60_000 }, (_, i) => row(i));
  const undo = new TaskUndo(path.join(dir, "undo"), dir);
  write(path.join(dir, "sales.csv"), rows.join("\n"));
  undo.keepContent("sales.csv");
  write(path.join(dir, "sales.csv"), rows.map((r, i) => (i % 3 === 1 ? `${r}0` : r)).join("\n"));
  const startedAt = performance.now();
  const [change] = undo.diffs();
  assert.ok(performance.now() - startedAt < 10_000, "minutes, line by line");
  assert.deepEqual(
    [change.removed.length, change.added.length],
    [59_998, 59_998],
    "all but the first and the last",
  );
  assert.deepEqual(undo.patch("sales.csv")?.lines.slice(2, 5), [
    "@@ -1,60000 +1,60000 @@",
    ` ${row(0)}`,
    `-${row(1)}`,
  ]);
});

class Writing extends FakeBrain {
  private readonly repo: string;
  private readonly writes: Record<string, string>[];

  constructor(repo: string, writes: Record<string, string>[], ...results: BrainResult[]) {
    super(...results);
    this.repo = repo;
    this.writes = writes;
  }

  override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
    if (request.beforeWrite) {
      const files = this.writes.shift() ?? {};
      for (const [i, [name, text]] of Object.entries(files).entries()) {
        const file = path.join(this.repo, name);
        request.beforeWrite(file);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, text, "utf-8");
        trace?.(
          newTraceEvent({
            kind: "tool_use",
            text: "",
            tool: "Write",
            call: `w${i}`,
            input: { file_path: file },
          }),
        );
      }
    }
    return super.run(request, trace);
  }
}

const everyRole = (dir: string): Record<string, string> =>
  Object.fromEntries(Object.values(Role).map((r) => [r, dir]));

test("test_undo_puts_back_what_the_task_wrote_and_takes_the_empty_folders_it_left_and_follows_links", () => {
  {
    freshHome();
    const tmp = temporaryFolder();
    const repo = path.join(tmp, "repo");
    mkdirSync(repo);
    write(path.join(repo, "a.py"), "old a\n");
    write(path.join(repo, "b.py"), "old b\n");
    const kept = new TaskUndo(path.join(tmp, "undo"), repo);
    for (const name of ["a.py", "new.py", "b.py"]) kept.keepContent(path.join(repo, name));
    write(path.join(repo, "a.py"), "task a 1\n");
    kept.keepContent("a.py");
    kept.keepContent(path.join(tmp, "outside.py"));
    for (const name of ["a.py", "new.py", "b.py"]) write(path.join(repo, name), `task ${name}\n`);
    kept.recordAfterRun();
    write(path.join(repo, "b.py"), "human b\n");

    const { put, left } = kept.restore();
    assert.deepEqual(
      [...put].sort(),
      ["a.py", "new.py"],
      "a second write (relative path) keeps the first original; outside the repo: not the task's to undo; someone edits it after the run",
    );
    assert.deepEqual(left, ["b.py"]);
    assert.equal(read(path.join(repo, "a.py")), "old a\n");
    assert.ok(!existsSync(path.join(repo, "new.py")), "the task created it");
    assert.equal(read(path.join(repo, "b.py")), "human b\n");
    assert.ok(!existsSync(path.join(tmp, "undo")));
    assert.deepEqual(kept.restore(), { put: [], left: [] });
  }
  {
    freshHome();
    const tmp = temporaryFolder();
    const repo = path.join(tmp, "repo");
    mkdirSync(path.join(repo, "gen", "deep"), { recursive: true });
    mkdirSync(path.join(repo, "src"));
    write(path.join(repo, "src", "old.ts"), "old\n");
    const kept = new TaskUndo(path.join(tmp, "undo"), repo);
    kept.keepContent(path.join(repo, "gen", "deep", "new.txt"), null);
    kept.keepContent(path.join(repo, "src", "made.ts"), null);
    write(path.join(repo, "gen", "deep", "new.txt"), "new\n");
    write(path.join(repo, "src", "made.ts"), "made\n");
    kept.recordAfterRun();

    assert.deepEqual(
      [...kept.restore().put].sort(),
      ["gen/deep/new.txt", "src/made.ts"],
      "a shell command made it, and its folders",
    );
    assert.ok(!existsSync(path.join(repo, "gen")), "left empty by the Reject: gone");
    assert.equal(
      read(path.join(repo, "src", "old.ts")),
      "old\n",
      "a folder that holds a file stays",
    );
    assert.ok(existsSync(repo), "and the repo itself, always");
  }
  {
    freshHome();
    const tmp = temporaryFolder();
    const repo = path.join(tmp, "repo");
    mkdirSync(repo);
    write(path.join(repo, "..env.bak"), "old\n");
    const link = path.join(tmp, "link");
    symlinkSync(repo, link, "junction");
    const kept = new TaskUndo(path.join(tmp, "undo"), repo);
    kept.keepContent(path.join(link, "new.py"));
    kept.keepContent(path.join(repo, "..env.bak"));
    write(path.join(repo, "new.py"), "x\n");
    write(path.join(repo, "..env.bak"), "new\n");
    assert.deepEqual(
      kept.diffs().map((d) => d.file),
      ["new.py", "..env.bak"],
      'a write reported through the link, file not there yet; in the repo, though its name starts with ".."',
    );
  }
  {
    freshHome();
    const tmp = temporaryFolder();
    const folder = path.join(tmp, "undo");
    mkdirSync(folder);
    writeFileSync(path.join(folder, "manifest.json"), "{not json", "utf-8");
    const kept = new TaskUndo(folder, tmp);
    assert.throws(
      () => kept.restore(),
      (e) => e instanceof InvalidValueError && e.message.includes("manifest.json"),
      "a broken manifest is a value error naming the file",
    );
  }
});

test("test_signals_and_manifest_errors_name_what_they_point_at", () => {
  {
    freshHome();
    const tmp = temporaryFolder();
    const repo = path.join(tmp, "repo");
    const before: Record<string, string> = {
      "tests/test_api.py": "assert f() == 2\n",
      "api.py": "x = 1\n",
      "pyproject.toml": "[tool.ruff]\nline-length = 100\n",
    };
    const after: Record<string, string> = {
      "tests/test_api.py": "assert f()\n",
      "api.py": "x = 1  # noqa: E501\n",
      "pyproject.toml": "[tool.ruff]\nline-length = 200\n",
      "tests/test_new.py": "def test_x():\n    assert g()\n",
    };
    for (const [name, text] of Object.entries(before)) {
      mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
      write(path.join(repo, name), text);
    }
    const kept = new TaskUndo(path.join(tmp, "undo"), repo);
    for (const [name, text] of Object.entries(after)) {
      kept.keepContent(path.join(repo, name));
      write(path.join(repo, name), text);
    }

    const { held, hints } = signals(kept.diffs());
    assert.deepEqual(held, [
      "edits tests: tests/test_api.py (-1 +1)",
      "edits check config: pyproject.toml (-1 +1)",
      "silences a check: api.py: x = 1  # noqa: E501",
    ]);
    assert.deepEqual(
      hints,
      ["adds tests: tests/test_new.py (+2)"],
      "an existing test changed; a new test is only worth knowing",
    );
  }
  {
    freshHome();
    const diff = (file: string): FileDiff[] => [{ file, removed: ["a"], added: ["b"] }];
    assert.deepEqual(
      signals(diff("web/tsconfig.app.json")).held,
      ["edits check config: web/tsconfig.app.json (-1 +1)"],
      "signals match config names with a star and keep case on every platform",
    );
    assert.deepEqual(signals(diff("Pyproject.toml")).held, []);
  }
});

test("test_a_rejected_change_is_undone_before_its_coder_reworks_it", async () => {
  const tmp = temporaryFolder();
  writeFileSync(path.join(tmp, "api.py"), "old\n", "utf-8");
  const brain = new Writing(
    tmp,
    [{ "api.py": "first\n", "new.py": "x\n" }, { "api.py": "second\n" }],
    result("s-ba", SPEC),
    result("s-plan", { tasks: [TASK] }),
    result("s-se", CHANGE),
    result("s-se", CHANGE),
  );
  const human = new FakeHumans();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    new InMemorySessionStore(),
    human,
    everyRole(tmp),
    lobbyDependencies(),
  );

  await orch.handle(newEvent("F", EventKind.REQUESTED, { request: "r", bypass: true }));
  await orch.waitIdle();
  assert.deepEqual(human.asked.at(-1), ["F", Gate.CHANGE, "api"]);
  assert.ok(existsSync(path.join(tmp, "new.py")));
  await orch.decide("F", false, { reason: "not like this" });
  await orch.waitIdle();

  const rework = (brain.requests.at(-1) as BrainRequest).instruction;
  assert.ok(rework.startsWith("Rework. Lead feedback: not like this"));
  assert.ok(
    rework.includes(
      "undid your rejected change: api.py, new.py back as they were before this task",
    ),
  );
  const said = "change (task api) undone: api.py, new.py put back as before the task";
  assert.ok(human.notices.some((n) => n[0] === "F" && n[1] === said));
  assert.equal(
    readFileSync(path.join(tmp, "api.py"), "utf-8"),
    "second\n",
    "The rework started from the old files: it rewrote api.py, and new.py is gone.",
  );
  assert.ok(!existsSync(path.join(tmp, "new.py")));
  assert.deepEqual(
    human.asked.at(-1),
    ["F", Gate.CHANGE, "api"],
    "the rework waits at the gate again",
  );
});
