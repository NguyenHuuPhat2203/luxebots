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
import { Undo } from "../src/repo/undo.ts";
import { InvalidValueError } from "../src/std/compat.ts";
import { lobbyDeps, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const write = (p: string, text: string) => writeFileSync(p, text, "utf-8");
const read = (p: string) => readFileSync(p, "utf-8");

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
  const dir = tmpDir();
  const row = (i: number) => `${i % 365},shop${i % 7},${(i * 37) % 1000}`;
  const rows = Array.from({ length: 60_000 }, (_, i) => row(i));
  const undo = new Undo(path.join(dir, "undo"), dir);
  write(path.join(dir, "sales.csv"), rows.join("\n"));
  undo.keep("sales.csv");
  write(path.join(dir, "sales.csv"), rows.map((r, i) => (i % 3 === 1 ? `${r}0` : r)).join("\n"));
  const at = performance.now();
  const [d] = undo.diffs();
  assert.ok(performance.now() - at < 10_000); // minutes, line by line
  assert.deepEqual([d.removed.length, d.added.length], [59_998, 59_998]); // all but the first and the last
  assert.deepEqual(undo.patch("sales.csv")?.lines.slice(2, 5), [
    "@@ -1,60000 +1,60000 @@",
    ` ${row(0)}`,
    `-${row(1)}`,
  ]);
});

/**
 * A coder writes its files the way Claude Code's file tools do: the PreToolUse hook
 * (`before_write`) first, then the write, seen as a tool call.
 */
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

const everyRole = (dir: string) => Object.fromEntries(Object.values(Role).map((r) => [r, dir]));

test("test_undo_puts_back_what_the_task_wrote_and_takes_the_empty_folders_it_left_and_follows_links", () => {
  {
    // undo puts back what the task wrote and leaves what changed after it
    freshHome();
    const tmp = tmpDir();
    const repo = path.join(tmp, "repo");
    mkdirSync(repo);
    write(path.join(repo, "a.py"), "old a\n");
    write(path.join(repo, "b.py"), "old b\n");
    const kept = new Undo(path.join(tmp, "undo"), repo);
    for (const name of ["a.py", "new.py", "b.py"]) kept.keep(path.join(repo, name));
    write(path.join(repo, "a.py"), "task a 1\n");
    kept.keep("a.py"); // a second write (relative path) keeps the first original
    kept.keep(path.join(tmp, "outside.py")); // outside the repo: not the task's to undo
    for (const name of ["a.py", "new.py", "b.py"]) write(path.join(repo, name), `task ${name}\n`);
    kept.seal();
    write(path.join(repo, "b.py"), "human b\n"); // someone edits it after the run

    const { put, left } = kept.restore();
    assert.deepEqual([...put].sort(), ["a.py", "new.py"]);
    assert.deepEqual(left, ["b.py"]);
    assert.equal(read(path.join(repo, "a.py")), "old a\n");
    assert.ok(!existsSync(path.join(repo, "new.py"))); // the task created it
    assert.equal(read(path.join(repo, "b.py")), "human b\n");
    assert.ok(!existsSync(path.join(tmp, "undo")));
    assert.deepEqual(kept.restore(), { put: [], left: [] });
  }
  {
    // a rejected new file takes the folders it left empty and no other
    freshHome();
    const tmp = tmpDir();
    const repo = path.join(tmp, "repo");
    mkdirSync(path.join(repo, "gen", "deep"), { recursive: true });
    mkdirSync(path.join(repo, "src"));
    write(path.join(repo, "src", "old.ts"), "old\n");
    const kept = new Undo(path.join(tmp, "undo"), repo);
    kept.keep(path.join(repo, "gen", "deep", "new.txt"), null); // a shell command made it, and its folders
    kept.keep(path.join(repo, "src", "made.ts"), null);
    write(path.join(repo, "gen", "deep", "new.txt"), "new\n");
    write(path.join(repo, "src", "made.ts"), "made\n");
    kept.seal();

    assert.deepEqual([...kept.restore().put].sort(), ["gen/deep/new.txt", "src/made.ts"]);
    assert.ok(!existsSync(path.join(repo, "gen"))); // left empty by the Reject: gone
    assert.equal(read(path.join(repo, "src", "old.ts")), "old\n"); // a folder that holds a file stays
    assert.ok(existsSync(repo)); // and the repo itself, always
  }
  {
    // keep follows a link to the workspace and keeps dot dot names
    freshHome();
    const tmp = tmpDir();
    const repo = path.join(tmp, "repo");
    mkdirSync(repo);
    write(path.join(repo, "..env.bak"), "old\n");
    const link = path.join(tmp, "link");
    symlinkSync(repo, link, "junction");
    const kept = new Undo(path.join(tmp, "undo"), repo);
    kept.keep(path.join(link, "new.py")); // a write reported through the link, file not there yet
    kept.keep(path.join(repo, "..env.bak")); // in the repo, though its name starts with ".."
    write(path.join(repo, "new.py"), "x\n");
    write(path.join(repo, "..env.bak"), "new\n");
    assert.deepEqual(
      kept.diffs().map((d) => d.file),
      ["new.py", "..env.bak"],
    );
  }
  {
    // a broken manifest is a value error naming the file
    freshHome();
    const tmp = tmpDir();
    const folder = path.join(tmp, "undo");
    mkdirSync(folder);
    writeFileSync(path.join(folder, "manifest.json"), "{not json", "utf-8");
    const kept = new Undo(folder, tmp);
    assert.throws(
      () => kept.restore(),
      (e) => e instanceof InvalidValueError && e.message.includes("manifest.json"),
    );
  }
});

test("test_signals_and_manifest_errors_name_what_they_point_at", () => {
  {
    // signals point at an edited test a silenced check and check config
    freshHome();
    const tmp = tmpDir();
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
    const kept = new Undo(path.join(tmp, "undo"), repo);
    for (const [name, text] of Object.entries(after)) {
      kept.keep(path.join(repo, name));
      write(path.join(repo, name), text);
    }

    const { held, hints } = signals(kept.diffs());
    assert.deepEqual(held, [
      "edits tests: tests/test_api.py (-1 +1)", // an existing test changed
      "edits check config: pyproject.toml (-1 +1)",
      "silences a check: api.py: x = 1  # noqa: E501",
    ]);
    assert.deepEqual(hints, ["adds tests: tests/test_new.py (+2)"]); // a new test is only worth knowing
  }
  {
    // signals match config names with a star and keep case on every platform
    freshHome();
    const diff = (file: string) => [{ file, removed: ["a"], added: ["b"] }];
    assert.deepEqual(signals(diff("web/tsconfig.app.json")).held, [
      "edits check config: web/tsconfig.app.json (-1 +1)",
    ]);
    assert.deepEqual(signals(diff("Pyproject.toml")).held, []);
  }
});

test("test_a_rejected_change_is_undone_before_its_coder_reworks_it", async () => {
  const tmp = tmpDir();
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
    lobbyDeps(),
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
  // The rework started from the old files: it rewrote api.py, and new.py is gone.
  assert.equal(readFileSync(path.join(tmp, "api.py"), "utf-8"), "second\n");
  assert.ok(!existsSync(path.join(tmp, "new.py")));
  assert.deepEqual(human.asked.at(-1), ["F", Gate.CHANGE, "api"]); // the rework waits at the gate again
});
