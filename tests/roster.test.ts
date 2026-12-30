import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { promptFor } from "../src/agents/agents.ts";
import { Roster } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { type BrainResult, newBrainResult, Role } from "../src/core/domain.ts";
import { Settings } from "../src/core/settings.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { ValueError } from "../src/std/compat.ts";
import { lobbyDeps, newLobby, tmpDir } from "./support/helpers.ts";

function agentDir(root: string, name: string, meta: string | null): void {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "SOUL.md"), `You are ${name}.`, "utf-8");
  if (meta !== null) writeFileSync(path.join(dir, "agent.json"), meta, "utf-8");
}

test("test_agents_are_loaded_from_their_folders_in_python_sort_order_and_a_broken_one_is_skipped_and_described", () => {
  {
    // copy template makes a live editable persona
    const roster = new Roster(tmpDir());
    const before = roster.persona(Role.SOFTWARE_ENGINEER);
    const dst = roster.copyTemplate("software-engineer");
    assert.ok(existsSync(path.join(dst, "SOUL.md")) && existsSync(path.join(dst, "BEHAVIOR.md")));
    assert.deepEqual(roster.persona(Role.SOFTWARE_ENGINEER), before); // 1:1 copy: nothing changes until edited
    writeFileSync(path.join(dst, "SOUL.md"), "You are the Go backend engineer.", "utf-8");
    assert.ok(
      roster.persona(Role.SOFTWARE_ENGINEER)[1].startsWith("You are the Go backend engineer."),
    );
    for (const bad of ["software-engineer", "nope", "", "developer"]) {
      assert.throws(() => roster.copyTemplate(bad), ValueError);
    }
  }

  {
    // folders load in the order python sorts paths
    const dir = tmpDir();
    for (const n of ["b", "A", "a2", "C"]) {
      mkdirSync(path.join(dir, n));
      writeFileSync(path.join(dir, n, "SOUL.md"), `You are ${n}.`, "utf-8");
    }
    const want = process.platform === "win32" ? ["A", "a2", "b", "C"] : ["A", "C", "a2", "b"];
    assert.deepEqual(
      new Roster(dir).load().map((a) => a.name),
      want,
    );
  }

  {
    // a broken agent json skips its folder and describe says why
    const root = tmpDir();
    agentDir(root, "good", '{"department": "billing"}');
    agentDir(root, "comma", '{"department": "x",}'); // a trailing comma
    agentDir(root, "stranger", '{"role": "wizard"}'); // no such role
    agentDir(root, "list", "[1, 2]"); // JSON, but not an object
    const roster = new Roster(root);

    // nothing throws: a turn of any agent, and the router, read the roster
    assert.deepEqual(
      roster.load().map((a) => a.name),
      ["good"],
    );
    assert.equal(roster.persona(Role.SOFTWARE_ENGINEER)[0], Role.SOFTWARE_ENGINEER);
    assert.ok(roster.consultants().length > 0);
    assert.deepEqual([...roster.departments().keys()], ["it-department", "good"]);
    assert.equal(roster.department("comma"), null);

    const said = roster.describe();
    assert.match(said, /good: department/);
    for (const name of ["comma", "stranger", "list"]) {
      assert.match(said, new RegExp(`${name}: skipped, agent\\.json`));
    }
    assert.match(said, /wizard/); // the reason names the bad role
  }
});

/** The request the router makes for one message typed in a lobby that works from `roster`. */
async function routerRequest(roster: Roster) {
  const route = {
    department: "it-department",
    model: "sonnet",
    effort: "low",
    flow: "none",
    feature_id: "",
    approved: false,
    reason: "",
  };
  const brain = new FakeBrain(
    newBrainResult({ session_id: "r", text: "", structured: route }),
    newBrainResult({ session_id: "d", text: "ok" }),
  );
  const human = new FakeChatHumans();
  const sessions = new InMemorySessionStore();
  const settings = new Settings(path.join(tmpDir(), "settings.json"));
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, { roster, settings });
  const lobby = newLobby(orch, brain, sessions, human, {
    roster,
    settings,
    memory: null,
  });
  await lobby.say("hi", { chat: "web:1" }).promise;
  return brain.requests[0];
}

const SPEC = {
  title: "T",
  user_stories: ["s"],
  acceptance_criteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};

const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

const routed = (structured: unknown): BrainResult =>
  newBrainResult({ session_id: "s-r", text: "", structured });

test("test_the_router_runs_on_its_copied_persona_or_the_built_in_one_and_custom_agents_come_from_files", async () => {
  {
    // a copied router persona is the prompt the router runs with
    const roster = new Roster(path.join(tmpDir(), "agents"));
    const copy = roster.copyTemplate(Role.ROUTER);
    writeFileSync(path.join(copy, "SOUL.md"), "You are the custom front desk.", "utf-8");
    const mine = await routerRequest(roster);
    assert.ok(mine.system_prompt.startsWith("You are the custom front desk."), mine.system_prompt);

    // the schema and the routing rules are the harness's, whatever the persona says
    const plain = await routerRequest(new Roster(path.join(tmpDir(), "agents")));
    assert.deepEqual(mine.output_schema, plain.output_schema);
    const rules = (system: string) => system.slice(system.indexOf(" Departments:"));
    assert.equal(rules(mine.system_prompt), rules(plain.system_prompt));
    assert.ok(mine.system_prompt.includes(" Departments: it-department:"));
  }

  {
    // a router without a copy runs on the built in persona
    const request = await routerRequest(new Roster(path.join(tmpDir(), "agents")));
    assert.ok(request.system_prompt.startsWith(promptFor(Role.ROUTER)));
    assert.equal(request.claude_code, false);
    assert.deepEqual(request.tools, []);
  }

  {
    // custom persona and consultant from files
    const tmp = tmpDir();
    const write = (rel: string, text: string) => {
      mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
      writeFileSync(path.join(tmp, rel), text, "utf-8");
    };
    write("ba-vn/SOUL.md", "Bạn là BA nói tiếng Việt.");
    write("ba-vn/BEHAVIOR.md", "Luôn hỏi lại khi mơ hồ.");
    write("ba-vn/agent.json", '{"role": "business-analyst"}');
    write("writer/SOUL.md", "You write release notes.");
    write("writer/agent.json", '{"description": "release notes", "tools": ["Read"]}');
    mkdirSync(path.join(tmp, "empty")); // no .md → ignored
    const roster = new Roster(tmp);

    // persona: SOUL first, then the rest by name; replaces the built-in BA prompt
    const [name, prompt] = roster.persona(Role.BUSINESS_ANALYST);
    assert.ok(
      name === "ba-vn" && prompt === "Bạn là BA nói tiếng Việt.\n\nLuôn hỏi lại khi mơ hồ.",
    );
    assert.equal(roster.persona(Role.SOFTWARE_ENGINEER)[0], "software-engineer");
    const team = new Map(roster.consultants().map((s) => [s.name, s]));
    assert.ok(!team.has("business-analyst") && team.get("ba-vn")?.prompt === prompt);
    assert.deepEqual(team.get("writer")?.tools, ["Read"]);
    assert.equal(team.get("writer")?.description, "release notes");
    assert.ok(roster.describe().includes("ba-vn") && roster.describe().includes("consultant"));

    // the flow uses the persona
    const brain = new FakeBrain(newBrainResult({ session_id: "s-ba", text: "", structured: SPEC }));
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      new FakeChatHumans(),
      {},
      { ...lobbyDeps(), roster },
    );

    await orch.startFeature("r");
    await orch.waitIdle();
    assert.equal(brain.requests.length, 1);
    const ba = brain.requests[0];
    const [fid] = orch.featureIds();
    assert.ok(ba.system_prompt.startsWith(prompt) && sessions.get(fid, Role.BUSINESS_ANALYST));
  }

  {
    // router picks department and model silently
    const dir = tmpDir();
    mkdirSync(path.join(dir, "hr"));
    writeFileSync(path.join(dir, "hr", "SOUL.md"), "You are HR.", "utf-8");
    writeFileSync(
      path.join(dir, "hr", "agent.json"),
      '{"department": "HR: leave, payroll, policies"}',
      "utf-8",
    );
    const roster = new Roster(dir);
    assert.deepEqual([...roster.departments().keys()], ["it-department", "hr"]);
    const brain = new FakeBrain(
      routed({ ...ROUTE, model: "opus", effort: "high" }),
      newBrainResult({ session_id: "s-dev", text: "ok" }),
      routed(ROUTE),
      newBrainResult({ session_id: "s-dev", text: "ok" }),
      routed({ ...ROUTE, department: "hr" }),
      newBrainResult({ session_id: "s-hr", text: "3 days left" }),
      routed({ ...ROUTE, department: "nope" }),
      newBrainResult({ session_id: "s-dev", text: "ok" }),
    );
    const sessions = new InMemorySessionStore();
    const human = new FakeChatHumans();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      {},
      { ...lobbyDeps(), roster },
    );
    const lobby = newLobby(orch, brain, sessions, human, {
      ...lobbyDeps(),
      roster,
    });

    for (const [text, model] of [
      ["design it", "auto"],
      ["x", "claude-haiku-5-5"],
      ["leave?", undefined],
      ["?", undefined],
    ] as const) {
      lobby.say(text, { model });
      await orch.waitIdle();
    }

    const r = brain.requests;
    assert.equal(r.length, 8);
    const router = r[0];
    assert.deepEqual([router.model, router.effort, router.tools], ["haiku", "low", []]);
    assert.ok(router.system_prompt.includes("hr: HR: leave"));
    assert.equal(router.session_id, null);
    assert.deepEqual([r[1].model, r[1].effort], ["opus", "high"]); // left to the router
    assert.deepEqual([r[3].model, r[3].effort], ["claude-haiku-5-5", "medium"]); // the human's pick, the default effort
    assert.ok(r[5].system_prompt.startsWith("You are HR."));
    assert.deepEqual(r[5].subagents, []);
    assert.ok(r[7].tools.includes("Edit")); // unknown department: IT
    assert.deepEqual([r[7].model, r[7].effort], ["sonnet", "medium"]); // nobody picked: the default
    assert.equal(sessions.get("", Role.ROUTER), null);
    assert.equal(sessions.get("", "department:hr"), "s-hr");
    assert.deepEqual(human.notices, []); // the router says nothing
  }
});

test("test_every_way_an_agent_json_can_be_wrong_skips_its_folder_with_a_reason_and_a_folder_without_persona_is_ignored", () => {
  const root = path.join(tmpDir(), "agents");
  const describe = () => new Roster(root).describe();
  // no custom agents at all: the hint says where to add one
  assert.match(describe(), /no custom agents yet; or add .*\/<name>\/SOUL\.md \(\+ agent\.json\)$/);
  agentDir(root, "array", "[1]");
  agentDir(root, "null", "null");
  agentDir(root, "number", "7");
  agentDir(root, "desc", '{"description": 5}');
  agentDir(root, "tools-text", '{"tools": "Read"}');
  agentDir(root, "tools-mixed", '{"tools": ["Read", 3]}');
  agentDir(root, "syntax", "{nope");
  agentDir(root, "role", '{"role": "not-a-role"}');
  mkdirSync(path.join(root, "empty"), { recursive: true }); // no SOUL.md: nothing to run
  writeFileSync(path.join(root, "stray.txt"), "a file, not a folder");
  agentDir(root, "fine", '{"tools": []}'); // no tools named: the read tools
  const said = describe();
  for (const [name, why] of [
    ["array", "agent.json is not an object"],
    ["null", "agent.json is not an object"],
    ["number", "agent.json is not an object"],
    ["desc", "agent.json: description is not text"],
    ["tools-text", "agent.json: tools is not a list of names"],
    ["tools-mixed", "agent.json: tools is not a list of names"],
  ]) {
    assert.ok(said.includes(`${name}: skipped, ${why}`), `${name}: ${said}`);
  }
  assert.match(said, /syntax: skipped, agent\.json: /);
  assert.match(said, /role: skipped, agent\.json: /);
  assert.ok(!said.includes("empty:") && !said.includes("stray"));
  assert.ok(said.includes("fine: consultant, "));
  assert.deepEqual(
    new Roster(root).load().map((a) => [a.name, a.tools.length > 0]),
    [["fine", true]],
  );
});
