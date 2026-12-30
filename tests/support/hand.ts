/** What the tests of slips in the chat apps and the editor share: a developer that writes files and makes tool calls as a script. */

import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { IT } from "../../src/agents/roster.ts";
import { FakeBrain } from "../../src/brains/brain.ts";
import { type Approval, type BrainRequest, newBrainResult } from "../../src/core/domain.ts";
import type { ToolData } from "../../src/core/wire.ts";
import type { Project } from "../../src/server/project.ts";
import { lobbySlips } from "../../src/server/slips.ts";
import { sleep } from "../../src/std/aio.ts";
import { personalApp, tmpDir } from "./helpers.ts";

const ROUTE = {
  department: IT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

/** A tool call the developer makes: the tool and its input. */
export type Call = [tool: string, input: Record<string, unknown>];
export const BASH: Call = ["Bash", { command: "npm test" }];
export const EDIT: Call = ["Edit", { file_path: "a.txt" }];

/** What a follow-up said: a text, or an object that carries one (the shape of a follow-up is the lobby's to change). */
function textOf(said: unknown): string {
  if (typeof said === "string") return said;
  return said && typeof said === "object" && "text" in said ? String(said.text) : "";
}

/**
 * The chat's developer: each turn writes `writes` (as Claude Code's file tools do), makes
 * `plan`'s calls at once and waits for every answer, then, with `hear`, reads the next message
 * the human types, and runs its Stop hook.
 */
export class ScriptedToolCaller extends FakeBrain {
  plan: Call[] = [];
  writes: Record<string, string> = {};
  hear = false;
  /** what each call was told: null ran, a text was denied with it */
  told: (string | null)[] = [];
  heard: string[] = [];
  readonly asked: string[] = [];
  reached = Promise.withResolvers<void>();
  private readonly repo: string;

  constructor(repo: string) {
    super();
    this.repo = repo;
  }

  override async run(request: BrainRequest, _trace?: unknown, signal?: AbortSignal) {
    if (!request.claudeCode) {
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    }
    this.asked.push(request.instruction);
    for (const [rel, text] of Object.entries(this.writes)) {
      const file = path.join(this.repo, rel);
      request.beforeWrite?.(file);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    this.writes = {};
    const own = signal ?? new AbortController().signal;
    const calls = this.plan
      .splice(0)
      .map(([tool, input]) => request.canUseTool?.(tool, input, own) ?? Promise.resolve(null));
    this.reached.resolve();
    this.told.push(...(await Promise.all(calls)));
    if (this.hear) this.heard.push(textOf(await request.steers?.(own)));
    await request.beforeStop?.(true);
    return newBrainResult({ sessionId: "s-dev", text: "done" });
  }
}

/** A personal app over a `Hand` in a repo of its own, the approval mode set to `mode`. */
export function toolCallerApp(mode: Approval = "yolo") {
  const dir = realpathSync.native(tmpDir()); // the on-disk spelling, as the editor names a workspace
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const brain = new ScriptedToolCaller(repo);
  const { app, project } = personalApp(dir, brain, { repo });
  if (mode !== "yolo") project.settings.setApproval(mode);
  /** The developer's next turn of `chat`: returns once its calls are made (and its files written). */
  const turn = async (chat: string, text = "go") => {
    brain.reached = Promise.withResolvers<void>();
    brain.told = [];
    const handle = project.lobby.say(text, { chat });
    await brain.reached.promise;
    return handle;
  };
  return { dir, repo, app, project, brain, turn };
}

/** The slips of `kind` the project waits on, as `[key, text]`. */
export const waitingSlips = (p: Project, kind: "tool" | "change"): [string, string][] =>
  lobbySlips(p)
    .filter((a) => a.kind === kind)
    .map((a) => [a.key, a.text]);

/** Wait (two seconds at most) until `done` holds: a turn the lobby started on its own has no handle to wait on. */
export async function eventually(done: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !done(); i++) await sleep(20);
}

/**
 * From now on the slip that asks before a repo's checks run is approved, for the rest of its
 * chat: for a test that asks before commands (`exec`, `always-ask`) and is not about the checks.
 */
export function checksAllowed(p: Project): void {
  const q = p.channels.subscribe();
  void (async () => {
    for (;;) {
      const m = await q.get();
      if (m.type === "ask" && m.kind === "tool" && (m.data as ToolData).tool === "checks") {
        p.lobby.answerSlip(m.channel, m.key, {
          approved: true,
          reason: "",
          scope: "chat",
        });
      }
    }
  })();
}
