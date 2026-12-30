import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FakeBrain } from "../../src/brains/brain.ts";
import {
  type Approval,
  type BrainRequest,
  type BrainResult,
  newBrainResult,
} from "../../src/core/domain.ts";
import type { ToolData } from "../../src/core/wire.ts";
import type { Project } from "../../src/server/project.ts";
import type { App } from "../../src/server/server.ts";
import { lobbySlips } from "../../src/server/slips.ts";
import { sleep, type TaskHandle } from "../../src/std/aio.ts";
import { personalApp, temporaryFolder } from "./helpers.ts";
import { ROUTE } from "./scripts.ts";

const EVENTUALLY_ROUNDS: number = 100;
const EVENTUALLY_ROUND_MS: number = 20;

export type Call = [tool: string, input: Record<string, unknown>];
export const BASH: Call = ["Bash", { command: "npm test" }];
export const EDIT: Call = ["Edit", { file_path: "a.txt" }];

function textOf(said: unknown): string {
  if (typeof said === "string") return said;
  return said && typeof said === "object" && "text" in said ? String(said.text) : "";
}

export class ScriptedToolCaller extends FakeBrain {
  plan: Call[] = [];
  writes: Record<string, string> = {};
  hear: boolean = false;
  told: (string | null)[] = [];
  heard: string[] = [];
  readonly asked: string[] = [];
  reached: PromiseWithResolvers<void> = Promise.withResolvers<void>();
  private readonly repo: string;

  constructor(repo: string) {
    super();
    this.repo = repo;
  }

  override async run(
    request: BrainRequest,
    _trace?: unknown,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!request.claudeCode) {
      const structured = { ...ROUTE, effort: "low" };
      return newBrainResult({ sessionId: "s-r", text: "", structured });
    }
    this.asked.push(request.instruction);
    this.writeFiles(request);
    const own = signal ?? new AbortController().signal;
    const calls = this.plan
      .splice(0)
      .map(
        ([tool, input]) => request.access.canUseTool?.(tool, input, own) ?? Promise.resolve(null),
      );
    this.reached.resolve();
    this.told.push(...(await Promise.all(calls)));
    if (this.hear) this.heard.push(textOf(await request.live.steers?.(own)));
    await request.hooks.beforeStop?.({ wroteFile: true });
    return newBrainResult({ sessionId: "s-dev", text: "done" });
  }

  private writeFiles(request: BrainRequest): void {
    for (const [relativePath, text] of Object.entries(this.writes)) {
      const file = path.join(this.repo, relativePath);
      request.hooks.beforeWrite?.(file);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    this.writes = {};
  }
}

export interface ToolCallerApp {
  dir: string;
  repo: string;
  app: App;
  project: Project;
  brain: ScriptedToolCaller;
  turn: (chat: string, text?: string) => Promise<TaskHandle<void>>;
}

export function toolCallerApp(mode: Approval = "yolo"): ToolCallerApp {
  const onDiskSpelling = realpathSync.native(temporaryFolder());
  const repo = path.join(onDiskSpelling, "repo");
  mkdirSync(repo, { recursive: true });
  const brain = new ScriptedToolCaller(repo);
  const { app, project } = personalApp(onDiskSpelling, brain, { repo });
  if (mode !== "yolo") project.settings.setApproval(mode);
  const turn = async (chat: string, text: string = "go"): Promise<TaskHandle<void>> => {
    brain.reached = Promise.withResolvers<void>();
    brain.told = [];
    const handle = project.lobby.say(text, { chat });
    await brain.reached.promise;
    return handle;
  };
  return { dir: onDiskSpelling, repo, app, project, brain, turn };
}

export const waitingSlips = (project: Project, kind: "tool" | "change"): [string, string][] =>
  lobbySlips(project)
    .filter((slip) => slip.kind === kind)
    .map((slip) => [slip.key, slip.text]);

export async function eventually(done: () => boolean): Promise<void> {
  for (let round = 0; round < EVENTUALLY_ROUNDS && !done(); round++) {
    await sleep(EVENTUALLY_ROUND_MS);
  }
}

export function checksAllowed(project: Project): void {
  const queue = project.channels.subscribe();
  void (async () => {
    for (;;) {
      const message = await queue.get();
      if (
        message.type === "ask" &&
        message.kind === "tool" &&
        (message.data as ToolData).tool === "checks"
      ) {
        project.lobby.answerSlip(message.channel, message.key, {
          approved: true,
          reason: "",
          scope: "chat",
        });
      }
    }
  })();
}
