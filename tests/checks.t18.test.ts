import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ClaudeAuth } from "../src/auth.ts";
import { FakeBrain } from "../src/brain.ts";
import type { Context } from "../src/context.ts";
import { newBrainResult, Role } from "../src/domain.ts";
import { FILE } from "../src/flow.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { Gate } from "../src/orchestrator/state.ts";
import { EventStore, Links } from "../src/orchestrator/store.ts";
import type { Roster } from "../src/roster.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import type { Settings } from "../src/settings.ts";
import { Commands } from "../src/ui/commands.ts";
import { tmpDir } from "./helpers.ts";

const TASK = {
  id: "api",
  role: "software-engineer",
  instruction: "api",
  depends_on: [],
  files: ["api.py"],
};
const CHANGE = { status: "changed", summary: "done", branch: "feat" };
const FLOW = '[flows.docs]\nabout = "docs only"\nsteps = ["code", "plan"]\ngates = ["done"]\n';

test("test_the_flow_command_starts_a_feature_on_a_declared_flow", async () => {
  const tmp = tmpDir();
  mkdirSync(path.join(tmp, ".luxebots"));
  writeFileSync(path.join(tmp, FILE), FLOW, "utf-8");
  const brain = new FakeBrain(
    newBrainResult({
      session_id: "s-plan",
      text: "",
      structured: { tasks: [TASK] },
      cost_usd: 0.1,
    }),
    newBrainResult({ session_id: "s-se", text: "", structured: CHANGE, cost_usd: 0.1 }),
  );
  const human = new FakeHumanChannel();
  const repos = Object.fromEntries(Object.values(Role).map((r) => [r, tmp]));
  const links = new Links();
  const orch = new Orchestrator(new EventStore(), brain, new InMemorySessionStore(), human, repos, {
    links,
  });
  const out: string[] = [];
  const say = async (_chat: string, text: string): Promise<void> => {
    out.push(text);
  };
  const none = null as never;
  const cmds = new Commands(
    none as ClaudeAuth,
    none as Settings,
    none as Roster,
    null,
    none as Context,
    orch,
    say,
    () => {},
  );

  await cmds.run("/flow", "web:1");
  await cmds.run("/flow nope fix the README", "web:1");
  await cmds.run("/flow docs fix the README", "web:1");
  await orch.waitIdle();
  await cmds.run("/stats", "web:1");

  assert.equal(out.length, 4);
  const [listed, refused, started] = out;
  assert.ok(listed.includes("- default (built in): spec → plan → code → qa → security"));
  assert.ok(listed.includes("- docs: plan → code; a human signs at done (docs only)"));
  assert.ok(refused.includes("no flow 'nope'") && refused.includes("docs"));
  const [f, ...rest] = orch.features();
  assert.equal(rest.length, 0);
  assert.ok(started.includes(f.id) && links.chat(f.id) === "web:1");
  assert.deepEqual(human.asked, [[f.id, Gate.DONE, null]]); // no spec, no review, one signature
});
