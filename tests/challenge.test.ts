import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { promptFor } from "../src/agents/agents.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  newTraceEvent,
  type TraceListener,
} from "../src/core/domain.ts";
import type { ChannelMessage } from "../src/core/wire.ts";
import { untilAborted } from "../src/std/aio.ts";
import {
  eventually,
  freshHome,
  personalApp,
  postJson,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";
import { CHAT, ScriptedWriter } from "./support/writer.ts";

const ANSWER = "Coupon users came back more often: 41.2% against 34.9%.";

class Studying extends ScriptedWriter {
  report: string | null = null;
  hangs = false;
  readonly reviews: BrainRequest[] = [];
  readonly reviewRefusals: (string | null)[] = [];

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!request.claudeCode) return super.run(request, trace, signal);
    if (request.outputSchema !== null) return this.reviewed(request, signal);
    this.asked.push(request.instruction);
    trace?.(newTraceEvent({ kind: "tool_use", text: "python rate.py", tool: "Bash", call: "1" }));
    trace?.(newTraceEvent({ kind: "tool_result", text: "rate 41.2", tool: "Bash", call: "1" }));
    if (this.report !== null) {
      this.script = { "analysis/coupon/report.md": this.report };
      this.report = null;
      this.writeAll(request);
    }
    trace?.(newTraceEvent({ kind: "text", text: ANSWER }));
    return newBrainResult({ sessionId: "s-dev", text: ANSWER });
  }

  private writeAll(request: BrainRequest): void {
    for (const [file, text] of Object.entries(this.script ?? {})) {
      const target = path.join(request.cwd, file);
      assert.equal(request.hooks.beforeWrite?.(target) ?? null, null);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    this.script = {};
  }

  private async reviewed(request: BrainRequest, signal?: AbortSignal): Promise<BrainResult> {
    this.reviews.push(request);
    if (this.hangs) await untilAborted(Promise.withResolvers<never>().promise, signal);
    for (const file of [
      "analysis/coupon/review/check.py",
      "analysis/coupon/report.md",
      "review",
      "../review/out.py",
      "data/review/sales.csv",
    ]) {
      this.reviewRefusals.push(request.hooks.beforeWrite?.(path.join(request.cwd, file)) ?? null);
    }
    return newBrainResult({
      sessionId: "s-review",
      text: "",
      structured: {
        objections: [{ weight: "blocks", text: "Only loyal customers got coupons: 0.6 points." }],
        checked: "Row counts match.",
      },
    });
  }
}

interface Studio {
  readonly brain: Studying;
  readonly project: ReturnType<typeof personalApp>["project"];
  readonly post: (route: string, body: object) => Promise<number>;
  readonly ask: (text: string, mode: string) => Promise<void>;
  readonly idle: () => Promise<void>;
  readonly notices: () => Extract<ChannelMessage, { type: "notify" }>[];
  readonly cards: () => Extract<ChannelMessage, { type: "notify" }>[];
  readonly answerRow: () => number;
}

async function inStudio(steps: (studio: Studio) => Promise<void>): Promise<void> {
  freshHome();
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(path.join(repo, "data", "review"), { recursive: true });
  writeFileSync(path.join(repo, "data", "review", "sales.csv"), "a\n1\n");
  const brain = new Studying(repo);
  const { app, project } = personalApp(dir, brain, { repo });
  const server = await startServer(app);
  const post = async (route: string, body: object): Promise<number> =>
    (await postJson(`${server.url}${route}`, { chat: CHAT, ...body })).status;
  const idle = async (): Promise<void> => {
    await eventually("the chat is idle", () => !project.lobby.running(CHAT));
  };
  const notices = (): Extract<ChannelMessage, { type: "notify" }>[] =>
    project.log.load(CHAT).flatMap((line) => (line.type === "notify" ? [line] : []));
  try {
    await steps({
      brain,
      project,
      post,
      idle,
      notices,
      cards: () => notices().filter((notice) => notice.challenge !== undefined),
      ask: async (text: string, mode: string): Promise<void> => {
        assert.equal(await post("/api/lobby", { text, mode }), 200);
        await idle();
      },
      answerRow: () =>
        project.log.load(CHAT).findLast((line) => line.type === "trace" && line.kind === "text")
          ?.id ?? -1,
    });
  } finally {
    await server.close();
  }
}

test("test_a_challenge_runs_the_reviewer_fenced_to_review_folders_and_its_card_can_be_sent_once", async () => {
  await inStudio(async ({ brain, project, post, ask, idle, cards, answerRow }) => {
    await ask("did the coupon work?", "analysis");
    assert.equal(brain.reviews.length, 0, "no report was written, so nothing runs on its own");
    assert.equal(await post("/api/challenge", { row: answerRow() + 999 }), 409);
    assert.equal(await post("/api/challenge", { row: answerRow() }), 200);
    await idle();

    const review = brain.reviews[0];
    assert.ok(review?.systemPrompt.startsWith(promptFor("method-review")));
    assert.deepEqual([...review.access.tools], ["Read", "Glob", "Grep", "Edit", "Write", "Bash"]);
    assert.equal(review.session.sessionId, null, "not the analyst's session");
    assert.equal(review.access.approval, project.settings.approval());
    assert.ok(review.access.canUseTool !== null, "its commands are asked about");
    for (const part of ["did the coupon work?", "python rate.py", "rate 41.2", ANSWER]) {
      assert.ok(review.instruction.includes(part), part);
    }
    assert.equal(brain.reviewRefusals[0], null, "its own folder");
    for (const refusal of brain.reviewRefusals.slice(1, 4)) assert.match(refusal ?? "", /review\//);
    assert.match(brain.reviewRefusals[4] ?? "", /data file is not edited/);

    const [card] = cards();
    assert.equal(
      card?.text,
      "Challenge: 1 objection\n- Blocks the claim. Only loyal customers got coupons: 0.6 points.\nRow counts match.",
    );
    assert.equal(card?.challenge?.startedBy, "human");

    const before = brain.asked.length;
    assert.equal(
      await post("/api/challenge/answer", { card: card?.challenge?.card, choice: "send" }),
      200,
    );
    await idle();
    assert.equal(brain.asked.length, before + 1);
    assert.match(
      brain.asked.at(-1) ?? "",
      /reviewer's[\s\S]*1\. Blocks the claim\. Only loyal[\s\S]*by its number/,
    );
    assert.ok(project.log.said(CHAT).includes("A method reviewer"));
    assert.equal(
      await post("/api/challenge/answer", { card: card?.challenge?.card, choice: "dismiss" }),
      409,
    );
  });
});

test("test_a_written_report_is_challenged_once_per_version_and_not_when_switched_off", async () => {
  await inStudio(async ({ brain, project, ask, cards }) => {
    const turn = async (report: string): Promise<number> => {
      brain.report = report;
      await ask("write the report", "analysis");
      return brain.reviews.length;
    };
    assert.equal(await turn("41.2% v1"), 1);
    assert.equal(cards().at(-1)?.challenge?.startedBy, "app");
    assert.match(cards().at(-1)?.text ?? "", /Started by the app/);
    assert.match(brain.reviews[0]?.instruction ?? "", /analysis\/coupon\/report\.md/);
    assert.equal(await turn("41.2% v1"), 1, "the same report again");
    assert.equal(await turn("41.2% v2"), 2);
    project.settings.setAutoChallenge(false);
    assert.equal(await turn("41.2% v3"), 2);
    assert.ok(existsSync(path.join(project.repo, "analysis", "coupon", "report.md")));
  });
});

test("test_a_chat_that_is_no_analysis_refuses_a_challenge_and_stop_ends_a_running_one", async () => {
  await inStudio(async ({ brain, project, post, ask, idle, cards, answerRow }) => {
    await ask("say a number", "one");
    assert.equal(await post("/api/challenge", { row: answerRow() }), 409);
    await ask("now look at the data", "analysis");
    brain.hangs = true;
    assert.equal(await post("/api/challenge", { row: answerRow() }), 200);
    await eventually("the reviewer runs", () => brain.reviews.length === 1);
    assert.equal(await post("/api/challenge", { row: answerRow() }), 409, "busy");
    assert.equal(project.lobby.stop(CHAT), true);
    await idle();
    assert.equal(cards().length, 0);
  });
});
