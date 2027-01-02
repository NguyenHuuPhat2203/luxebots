import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Approvals } from "../src/chat/approvals.ts";
import { Metrics } from "../src/chat/metrics.ts";
import {
  APPROVALS,
  type Approval,
  type BrainRequest,
  type BrainResult,
  type RequestAccess,
} from "../src/core/domain.ts";
import type { MetricsBody, SlipMessage, ToolData } from "../src/core/wire.ts";
import { labelOf, slipText, verbs } from "../src/server/lines.ts";
import {
  eventually,
  freshHome,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";
import { ScriptedWriter } from "./support/writer.ts";

const SCRIPT: string = "analysis/metrics/net_revenue.py";
const PROPOSAL: Record<string, unknown> = {
  name: "Net revenue",
  means: "Paid orders minus refunds.",
  script: SCRIPT,
  printed: "loading\nMETRIC net_revenue=1204300\n",
  unit: "USD",
};

type Gate = NonNullable<RequestAccess["canUseTool"]>;

function repoWithScript(): { repo: string; write: (text: string) => void } {
  const repo = path.join(temporaryFolder(), "repo");
  mkdirSync(path.join(repo, "analysis/metrics"), { recursive: true });
  const write = (text: string): void => writeFileSync(path.join(repo, SCRIPT), text);
  write("print(1)\n");
  return { repo, write };
}

test("test_a_proposed_metric_waits_for_the_human_in_every_approval_mode_and_only_a_yes_keeps_it", async () => {
  freshHome();
  const { repo, write } = repoWithScript();
  const slips: { key: string; text: string; data: ToolData }[] = [];
  const approvals = new Approvals({
    slip: (_chat: string, _kind: "tool", key: string, text: string, data: ToolData): void =>
      void slips.push({ key, text, data }),
    slipClosed: () => undefined,
  });
  const file = path.join(temporaryFolder(), "metrics.json");
  const metrics = new Metrics({ file, root: repo, owner: "", now: () => 5000 });
  const { tool, question } = metrics.endorsing(repo);
  const gate = (mode: Approval): Gate =>
    approvals.gate("c", mode, new Map([[tool.name, question]]));
  const signal = new AbortController().signal;
  const propose = async (
    mode: Approval,
    input: Record<string, unknown>,
    verdict: { approved: boolean; reason?: string; scope?: "chat" },
  ): Promise<string> => {
    const before = slips.length;
    const asked = gate(mode)(tool.name, input, signal, "keep");
    assert.equal(slips.length, before + 1, `${mode} asks`);
    approvals.answer("c", slips.at(-1)?.key ?? "", verdict);
    return (await asked) ?? (await tool.handler(input));
  };

  for (const mode of APPROVALS) {
    const denied = await propose(mode, { ...PROPOSAL }, { approved: false, reason: "without tax" });
    assert.equal(denied, "without tax");
    assert.deepEqual(metrics.list(), [], mode);
  }
  for (const mode of APPROVALS) {
    const yes = await propose(mode, { ...PROPOSAL }, { approved: true, scope: "chat" });
    assert.match(yes, /kept: Net revenue/, `${mode}: a grant for the chat does not skip the next`);
  }
  assert.equal(
    slips[0]?.text,
    "Keep this definition?\nNet revenue: Paid orders minus refunds.\n" +
      `Computed by ${SCRIPT}. On today's data: 1,204,300 USD.`,
  );
  assert.deepEqual(new Metrics({ file, root: repo, owner: "" }).list(), [
    {
      slug: "net_revenue",
      name: "Net revenue",
      means: "Paid orders minus refunds.",
      script: SCRIPT,
      value: "1,204,300 USD",
      endorsedBy: "",
      endorsedAt: 5,
      changed: false,
    },
  ]);

  const ask: SlipMessage = {
    type: "ask",
    kind: "tool",
    key: "tool:1",
    channel: "c",
    gate: null,
    taskId: null,
    text: slips[0]?.text ?? "",
    data: slips[0]?.data ?? null,
  };
  assert.deepEqual(
    verbs(ask).map((verb) => labelOf(verb, ask)),
    ["Approve", "Deny"],
  );
  assert.doesNotMatch(slipText(ask), /```/);

  const refusals: [Record<string, unknown>, RegExp][] = [
    [{ ...PROPOSAL, script: "../outside.py" }, /no such script/],
    [{ ...PROPOSAL, printed: "METRIC churn=1" }, /METRIC net_revenue=<number>/],
    [{ ...PROPOSAL, name: "  " }, /name is 1 to/],
  ];
  for (const [input, why] of refusals) {
    const before = slips.length;
    assert.match((await gate("yolo")(tool.name, input, signal, "keep")) ?? "", why);
    assert.equal(slips.length, before, "nothing to ask the human about");
  }

  await assert.rejects(tool.handler({ ...PROPOSAL }), /no human was asked/);
  const swapped = { ...PROPOSAL };
  const waiting = gate("exec")(tool.name, swapped, signal, "keep");
  write("print(2)\n");
  approvals.answer("c", slips.at(-1)?.key ?? "", { approved: true });
  assert.equal(await waiting, null);
  await assert.rejects(tool.handler(swapped), /script changed while/);
  assert.equal(metrics.list()[0]?.changed, true);
});

class Analyst extends ScriptedWriter {
  readonly runs: BrainRequest[] = [];
  proposal: Record<string, unknown> | null = null;

  override async run(
    request: BrainRequest,
    trace?: Parameters<ScriptedWriter["run"]>[1],
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (request.claudeCode) {
      this.runs.push(request);
      const tool = request.access.functions.find((lent) => lent.name === "endorse_metric");
      const input = this.proposal;
      this.proposal = null;
      if (tool && input) {
        const stop = signal ?? new AbortController().signal;
        const refused = await request.access.canUseTool?.(tool.name, input, stop, "keep");
        if (refused === null) await tool.handler(input);
      }
    }
    return super.run(request, trace, signal);
  }
}

test("test_an_analysis_turn_is_told_the_endorsed_metrics_and_the_routes_list_and_drop_them", async () => {
  freshHome();
  const { repo, write } = repoWithScript();
  const brain = new Analyst(repo);
  const { app, project } = personalApp(path.dirname(repo), brain, { repo });
  const server = await startServer(app);
  const turn = async (chat: string, mode?: "analysis"): Promise<BrainRequest> => {
    await project.lobby.say("how much?", { chat, mode }).promise;
    await project.orch.waitIdle();
    return brain.runs.at(-1) as BrainRequest;
  };
  const listed = async (): Promise<MetricsBody["metrics"]> =>
    ((await (await fetch(`${server.url}/api/metrics`)).json()) as MetricsBody).metrics;
  const drop = async (): Promise<number> =>
    (await fetch(`${server.url}/api/metrics/net_revenue`, { method: "DELETE" })).status;
  try {
    brain.proposal = { ...PROPOSAL };
    const proposing = turn("web:1", "analysis");
    await eventually("the slip", () => project.approvals.asking("web:1") !== null);
    project.approvals.answer("web:1", project.approvals.asking("web:1") ?? "", { approved: true });
    assert.doesNotMatch((await proposing).instruction, /Endorsed metrics/);
    assert.deepEqual(
      (await listed()).map(({ slug, changed }) => [slug, changed]),
      [["net_revenue", false]],
    );

    const told = await turn("web:1");
    assert.match(
      told.instruction,
      /Endorsed metrics[\s\S]*Net revenue \(metric=net_revenue\): Paid orders minus refunds\. Script: analysis\/metrics\/net_revenue\.py/,
    );
    const other = await turn("web:2");
    assert.doesNotMatch(other.instruction, /Endorsed metrics/);
    assert.ok(!other.access.functions.some((lent) => lent.name === "endorse_metric"));

    write("print(2)\n");
    assert.equal((await listed())[0]?.changed, true);
    assert.match(
      (await turn("web:1")).instruction,
      /net_revenue\.py changed since it was endorsed, so it is not endorsed now/,
    );

    assert.equal(await drop(), 200);
    assert.equal(await drop(), 404);
    assert.deepEqual(await listed(), []);
  } finally {
    await server.close();
  }
});
