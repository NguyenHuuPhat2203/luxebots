import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import type { BrainRequest, BrainResult, Trace } from "../src/domain.ts";
import { newBrainResult, newTraceEvent, Role } from "../src/domain.ts";
import { FILE } from "../src/flow.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventKind, Gate, newEvent } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { lobbyDeps, tmpDir } from "./helpers.ts";

const SPEC = {
  title: "Export",
  user_stories: ["s"],
  acceptance_criteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const TASK = {
  id: "api",
  role: "software-engineer",
  instruction: "api",
  depends_on: [],
  files: ["api.py"],
};
const CHANGE = { status: "changed", summary: "done", branch: "feat" };

const result = (session_id: string, structured: unknown): BrainResult =>
  newBrainResult({ session_id, text: "", structured });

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

  override async run(request: BrainRequest, trace?: Trace): Promise<BrainResult> {
    if (request.before_write) {
      const files = this.writes.shift() ?? {};
      for (const [i, [name, text]] of Object.entries(files).entries()) {
        const file = path.join(this.repo, name);
        request.before_write(file);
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
  const human = new FakeHumanChannel();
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

test("test_a_change_to_a_held_path_waits_for_a_human_though_its_checks_pass", async () => {
  const tmp = tmpDir();
  mkdirSync(path.join(tmp, ".luxebots"));
  const argv = JSON.stringify([
    process.execPath.replaceAll("\\", "/"),
    "-e",
    "console.log('2 passed')",
  ]);
  const declared =
    `auto_approve_change = true\n[checks.tests]\nrun = ${argv}\n` +
    '[change_gate]\npaths = ["auth/"]\n';
  writeFileSync(path.join(tmp, FILE), declared, "utf-8");
  const brain = new Writing(
    tmp,
    [{ "auth/login.py": "token = 1  # noqa: S105\n" }],
    result("s-ba", SPEC),
    result("s-plan", { tasks: [{ ...TASK, files: ["auth/login.py"] }] }),
    result("s-se", CHANGE),
  );
  const human = new FakeHumanChannel();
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

  assert.deepEqual(human.asked, [["F", Gate.CHANGE, "api"]]); // green and opted in, yet held
  const change = orch.feature("F").changes.get("api");
  assert.equal(change?.checks?.[0].ok, true);
  assert.deepEqual(change?.held, [
    "touches auth/login.py (auth/)",
    "silences a check: auth/login.py: token = 1  # noqa: S105",
  ]);
});
