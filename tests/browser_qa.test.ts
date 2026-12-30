import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { type BrainResult, type FeatureSpec, newBrainResult, Role } from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import { record } from "../src/orchestrator/record.ts";
import {
  type AskHuman,
  EventKind,
  Feature,
  type FeatureEvent,
  Gate,
  newEvent,
  State,
  step,
} from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { Browser, BrowserError } from "../src/repo/browser.ts";
import { lobbyDependencies, temporaryFolder } from "./support/helpers.ts";

const SPEC: FeatureSpec = {
  title: "Bell",
  userStories: ["s"],
  acceptanceCriteria: [
    { text: "the code has a Bell component", verify: "read" },
    { text: "clicking the bell lists three tabs", verify: "run" },
    { text: "the bell looks like a bell", verify: "human" },
  ],
  questions: [],
};
const PASS = { findings: [], unverified: [], summary: "ok" };
const PASS_VERIFIED = { findings: [], unverified: [], summary: "ok", verified: [] };

function atQa(): Feature {
  const feature = new Feature("F1", { request: "bell", state: State.QA, spec: SPEC });
  feature.shipped = new Map([["ui", { status: "changed", summary: "bell", files: [] }]]);
  return feature;
}

function reviewed(role: Role, report: Record<string, unknown> = {}): FeatureEvent {
  const payload = { role, taskId: null, output: { ...PASS, ...report }, costUsd: 0.0 };
  return newEvent("F1", EventKind.AGENT_FINISHED, payload);
}

test("test_qa_shows_what_it_saw_in_the_app_at_the_done_gate_and_is_believed_only_for_screenshots_the_harness_saw_it_take", async () => {
  {
    let feature = atQa();
    const seen = [
      { criterion: 2, shot: "tabs.png" },
      { criterion: 9, shot: "tabs.png" },
    ];
    step(
      feature,
      reviewed(Role.QUALITY_ASSURANCE, { verified: seen, shots: ["tabs.png", "icon.png"] }),
    );
    const [done] = step(feature, reviewed(Role.DEVOPS_ENGINEER)) as AskHuman[];
    assert.equal(done.gate, Gate.DONE);
    assert.ok(done.text.includes("Seen holding in the running app (screenshot):"));
    assert.ok(done.text.includes("- clicking the bell lists three tabs (tabs.png)"));
    const yourself = done.text.split("Check these yourself")[1];
    assert.ok(yourself.includes("the bell looks like a bell") && !yourself.includes("three tabs"));
    assert.deepEqual(done.data, {
      feature: "F1",
      shots: [
        { name: "tabs.png", note: "clicking the bell lists three tabs" },
        { name: "icon.png", note: "" },
      ],
    });
    assert.ok(
      record(feature).includes("- clicking the bell lists three tabs (screenshot `tabs.png`)"),
    );

    feature = atQa();
    const broken = {
      title: "the bell lists two tabs",
      body: "1. open /\n2. click the bell",
      priority: 1,
      confidence: 0.9,
      location: "/",
      kind: "service",
      owner: "ui-engineer",
    };
    const [bugs] = step(
      feature,
      reviewed(Role.QUALITY_ASSURANCE, { findings: [broken], shots: ["tabs.png"] }),
    ) as AskHuman[];
    assert.ok(bugs.gate === Gate.BUGS && bugs.text.includes("click the bell"));
  }
  {
    const tmp = temporaryFolder();
    const claim = { ...PASS_VERIFIED, verified: [{ criterion: 2, shot: "tabs.png" }] };

    async function flow(repo: string): Promise<[Feature, FakeBrain, FakeHumans]> {
      const task = { id: "ui", role: "ui-engineer", instruction: "i", dependsOn: [], files: [] };
      const res = (structured: unknown): BrainResult =>
        newBrainResult({ sessionId: "s", text: "", structured });
      const brain = new FakeBrain(
        res(SPEC),
        res({ tasks: [task] }),
        res({ status: "changed", summary: "d" }),
        res(claim),
        res(PASS_VERIFIED),
      );
      const human = new FakeHumans();
      const orch = new Orchestrator(
        new EventStore(),
        brain,
        new InMemorySessionStore(),
        human,
        Object.fromEntries(Object.values(Role).map((r) => [r, repo])),
        { ...lobbyDependencies(), shots: path.join(repo, "shots") },
      );

      const fid = await orch.startFeature("bell", { bypass: true });
      await orch.waitIdle();
      await orch.decide(fid, true);
      await orch.waitIdle();

      const [only] = orch.featureIds();
      assert.equal(only, fid);
      return [orch.feature(fid), brain, human];
    }

    const first = await flow(tmp);
    assert.ok(first[0].state === State.DONE_GATE && first[0].reports[0][1].verified.length === 0);
    assert.equal(first[1].requests[3].access.functions.length, 0);
    assert.ok(!first[1].requests[3].instruction.includes("browser_"));
    assert.ok(!first[1].requests[0].instruction.includes("QA opens it"));

    mkdirSync(path.join(tmp, ".luxebots"));
    writeFileSync(
      path.join(tmp, CHECKS_FILE),
      '[staging]\nrun = "no-such-program-xyz"\nurl = "http://127.0.0.1:9"\n',
      "utf-8",
    );
    const [feature, brain, human] = await flow(tmp);
    assert.ok(feature.state === State.DONE_GATE && feature.reports[0][1].verified.length === 0);
    assert.equal(brain.requests[3].access.functions.length, 0);
    assert.ok(
      brain.requests[0].instruction.includes("QA opens it"),
      "With an app declared, whoever writes the spec knows QA can check a page by using it.",
    );
    assert.ok(!brain.requests[1].instruction.includes("QA opens it"));
    assert.ok(
      human.notices.some(([, n]) =>
        n.includes("QA reads only, the app was not started: not found"),
      ),
    );
  }
});

test("test_qa_picks_an_option_and_the_page_diff_keeps_lines_that_look_like_markers", async (context) => {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(
      "<button onclick=\"p.textContent='++ x'\">Flip</button><p id=p>-- x</p>" +
        "<p>a</p><p>b</p><p>c</p><p>d</p><p>e</p><p>f</p>" +
        '<label>Show <select onchange="q.textContent=this.value"><option value=all>all</option>' +
        "<option value=high>high only</option></select></label><p id=q>all</p>",
    );
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let browser: Browser | undefined;
  try {
    try {
      browser = await Browser.open(url, path.join(temporaryFolder(), "shots"), 5);
    } catch (error) {
      if (error instanceof BrowserError) return context.skip(error.message);
      throw error;
    }
    const use = Object.fromEntries(browser.tools().map((f) => [f.name, f.handler]));
    const page = await use.browser_open({ path: "/" });
    const ref = page.split('button "Flip" [ref=')[1].split("]")[0];
    const lines = (await use.browser_click({ ref })).split("\n");
    assert.ok(lines.some((l) => l.startsWith("-") && l.endsWith(`"-- x"`)));
    assert.ok(lines.some((l) => l.startsWith("+") && l.endsWith("++ x")));

    const show = page.split('combobox "Show" [ref=')[1].split("]")[0];
    const picked = await use.browser_fill({ ref: show, value: "high only" });
    assert.ok(/^\+.*: high$/m.test(picked), picked);
  } finally {
    await browser?.stop().catch(() => {});
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
  }
});
