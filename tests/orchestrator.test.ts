import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentError, DeveloperAgent } from "../src/agents.ts";
import { Event, sleep } from "../src/aio.ts";
import { FakeBrain } from "../src/brain.ts";
import type { BrainRequest, BrainResult, Trace } from "../src/domain.ts";
import { newAgentTask, newBrainResult, newTraceEvent } from "../src/domain.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { tmpDir } from "./helpers.ts";

test("test_a_run_is_stopped_once_it_shows_no_sign_of_work_or_runs_too_long", async () => {
  const tmp = tmpDir();

  /** Works for `beats` steps (a sign of work every 20 ms), then answers or hangs. */
  class Slow extends FakeBrain {
    private readonly beats: number;
    private readonly hang: boolean;

    constructor(beats: number, hang = false) {
      super(newBrainResult({ session_id: "s", text: "done" }));
      this.beats = beats;
      this.hang = hang;
    }

    override async run(
      request: BrainRequest,
      trace?: Trace,
      signal?: AbortSignal,
    ): Promise<BrainResult> {
      for (let i = 0; i < this.beats; i++) {
        await sleep(20, signal);
        trace?.(newTraceEvent({ kind: "delta", text: "x" }));
      }
      if (this.hang) await new Event().wait(signal); // a stuck tool: nothing ever comes again
      return super.run(request, trace);
    }
  }

  async function run(brain: FakeBrain, idle: number, total: number): Promise<string> {
    const dev = new DeveloperAgent(brain, new InMemorySessionStore(), {
      skillsIn: tmp,
      idleS: idle,
      runS: total,
    });
    return (await dev.run(newAgentTask({ channel: "web:1", instruction: "go", cwd: tmp }))).output;
  }

  // a beat is 20 ms against an idle limit of 0.5 s: a busy machine cannot make steady work look idle
  assert.equal(await run(new Slow(15), 0.5, 5), "done"); // 0.3 s of steady work is not idle
  await assert.rejects(
    run(new Slow(2, true), 0.5, 5),
    (e) => e instanceof AgentError && /no sign of work for 0\.5 s: stopped/.test(e.message),
  );
  await assert.rejects(
    run(new Slow(1000), 0.5, 0.5), // beats never stop, so only the total limit can stop it
    (e) => e instanceof AgentError && /still running after 0\.5 s: stopped/.test(e.message),
  );
});
