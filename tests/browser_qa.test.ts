import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { newBrainResult, Role, type Spec } from "../src/core/domain.ts";
import { FILE } from "../src/core/flow.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import { record } from "../src/orchestrator/record.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import {
  type AskHuman,
  EventKind,
  Feature,
  Gate,
  newEvent,
  State,
  step,
} from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { Browser, BrowserError } from "../src/repo/browser.ts";
import { lobbyDeps, tmpDir } from "./support/helpers.ts";

const SPEC: Spec = {
  title: "Bell",
  user_stories: ["s"],
  acceptance_criteria: [
    { text: "the code has a Bell component", verify: "read" },
    { text: "clicking the bell lists three tabs", verify: "run" },
    { text: "the bell looks like a bell", verify: "human" },
  ],
  questions: [],
};
const PASS = { findings: [], unverified: [], summary: "ok" };
const PASS_VERIFIED = { findings: [], unverified: [], summary: "ok", verified: [] };

/** `folder` served on a free port of this machine: its origin, and a way to stop it. */
async function site(folder: string): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = http.createServer((_q, r) => {
    r.setHeader("content-type", "text/html; charset=utf-8");
    r.end(readFileSync(path.join(folder, "index.html")));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((ok) => server.close(() => ok()));
    },
  };
}

test("test_the_browser_acts_by_ref_says_what_changed_and_stays_on_the_app", async (t) => {
  const dir = tmpDir();
  const other = path.join(dir, "other");
  const app = path.join(dir, "app");
  mkdirSync(other);
  mkdirSync(app);
  writeFileSync(path.join(other, "index.html"), "<h1>luxebots</h1><button>Approve</button>");
  const elsewhere = await site(other);
  const origin = await site(app);
  try {
    writeFileSync(
      path.join(app, "index.html"),
      `<button id=b onclick="this.textContent='Saved'">Save</button>` +
        `<a href='${elsewhere.origin}/'>out</a><p id=p>idle</p>` +
        `<button onclick="fetch('${elsewhere.origin}/').then(() => p.textContent = 'leaked',` +
        ` () => p.textContent = 'stopped')">Call</button>`,
    );
    let browser: Browser;
    try {
      browser = await Browser.open(origin.origin, path.join(dir, "shots"), 5);
    } catch (e) {
      if (e instanceof BrowserError) return t.skip(e.message);
      throw e;
    }
    try {
      const use = Object.fromEntries(browser.tools().map((f) => [f.name, f.handler]));
      const ref = (label: string, tree: string) => tree.split(`"${label}" [ref=`)[1].split("]")[0];
      const page = await use.browser_open({ path: "/" });
      assert.ok(page.includes("data from the app under test") && page.includes('button "Save"'));
      assert.ok((await use.browser_open({ path: elsewhere.origin })).startsWith("error: a path"));

      let said = await use.browser_click({ ref: ref("Save", page) });
      assert.ok(
        said.replaceAll("  ", "").includes('+- button "Saved"') && !said.includes("Approve"),
      );
      assert.ok((await use.browser_click({ ref: "e999" })).includes("no element 'e999'"));

      const back = await use.browser_click({ ref: ref("out", page) });
      assert.ok(back.startsWith("refused: that leads outside the app under test"));
      assert.ok(!back.includes('button "Saved"') && back.includes('button "Save"')); // the app, reloaded
      // A reloaded page has new refs: one from the old tree is refused at once.
      assert.ok((await use.browser_click({ ref: ref("Call", page) })).includes("no element"));

      said = await use.browser_click({ ref: ref("Call", back) });
      assert.ok(said.includes("stopped") && !said.includes("leaked"));
      assert.ok(!(await use.browser_wait({ text: "stopped" })).startsWith("error"));

      assert.equal(
        await use.browser_shot({ name: "../x" }),
        "error: name is lowercase-kebab-case, like bell-open",
      );
      assert.equal(await use.browser_shot({ name: "after-save" }), "saved after-save.png");
      assert.deepEqual(browser.shots, ["after-save.png"]);
      assert.ok(statSync(path.join(dir, "shots", "after-save.png")).size > 0);
      assert.ok(
        (await use.browser_press({ key: "Tab" })).startsWith("error: no browser actions left"),
      );
    } finally {
      await browser.stop();
    }
  } finally {
    await elsewhere.close();
    await origin.close();
  }
});

function atQa(): Feature {
  const f = new Feature("F1", { request: "bell", state: State.QA, spec: SPEC });
  f.shipped = new Map([["ui", { status: "changed", summary: "bell", branch: "b", files: [] }]]);
  return f;
}

function reviewed(role: Role, report: Record<string, unknown> = {}) {
  const payload = { role, task_id: null, output: { ...PASS, ...report }, cost_usd: 0.0 };
  return newEvent("F1", EventKind.AGENT_FINISHED, payload);
}

test("test_the_done_gate_shows_what_qa_saw_in_the_app_and_stops_asking_the_human_for_it", () => {
  let f = atQa();
  const seen = [
    { criterion: 2, shot: "tabs.png" },
    { criterion: 9, shot: "tabs.png" },
  ];
  step(f, reviewed(Role.QUALITY_ASSURANCE, { verified: seen, shots: ["tabs.png", "icon.png"] }));
  const [done] = step(f, reviewed(Role.DEVOPS_ENGINEER)) as AskHuman[];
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
  assert.ok(record(f).includes("- clicking the bell lists three tabs (screenshot `tabs.png`)"));

  // A criterion that fails in the app is a finding like any other: it blocks at P1.
  f = atQa();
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
    f,
    reviewed(Role.QUALITY_ASSURANCE, { findings: [broken], shots: ["tabs.png"] }),
  ) as AskHuman[];
  assert.ok(bugs.gate === Gate.BUGS && bugs.text.includes("click the bell"));
});

test("test_qa_is_believed_only_for_screenshots_the_harness_saw_it_take", async () => {
  /**
   * Without an app declared no browser is lent, so nothing QA lists as verified counts;
   * an app that does not start is said, and the review goes on by reading.
   */
  const tmp = tmpDir();
  const claim = { ...PASS_VERIFIED, verified: [{ criterion: 2, shot: "tabs.png" }] };

  async function flow(repo: string): Promise<[Feature, FakeBrain, FakeHumans]> {
    const task = { id: "ui", role: "ui-engineer", instruction: "i", depends_on: [], files: [] };
    const res = (structured: unknown) => newBrainResult({ session_id: "s", text: "", structured });
    const brain = new FakeBrain(
      res(SPEC),
      res({ tasks: [task] }),
      res({ status: "changed", summary: "d", branch: "b" }),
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
      { ...lobbyDeps(), shots: path.join(repo, "shots") },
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
  assert.equal(first[1].requests[3].functions.length, 0);
  assert.ok(!first[1].requests[3].instruction.includes("browser_"));

  mkdirSync(path.join(tmp, ".luxebots"));
  writeFileSync(
    path.join(tmp, FILE),
    '[staging]\nrun = "no-such-program-xyz"\nurl = "http://127.0.0.1:9"\n',
    "utf-8",
  );
  const [f, brain, human] = await flow(tmp);
  assert.ok(f.state === State.DONE_GATE && f.reports[0][1].verified.length === 0);
  assert.equal(brain.requests[3].functions.length, 0);
  assert.ok(
    human.notices.some(([, n]) => n.includes("QA reads only, the app was not started: not found")),
  );
});
