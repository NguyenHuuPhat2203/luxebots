import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FakeBrain } from "../../src/brains/brain.ts";
import { InMemorySessionStore } from "../../src/brains/sessions.ts";
import { Approvals } from "../../src/chat/approvals.ts";
import { type ChangeMemory, Changes } from "../../src/chat/changes.ts";
import { FakeChatHumans } from "../../src/chat/humans.ts";
import type { Lobby } from "../../src/chat/lobby.ts";
import { type BrainRequest, type BrainResult, newBrainResult } from "../../src/core/domain.ts";
import { CHECKS_FILE } from "../../src/core/flow.ts";
import { Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import { EventStore } from "../../src/orchestrator/store.ts";
import { NEVER_REFUSED } from "../../src/repo/checks.ts";
import { untilAborted } from "../../src/std/aio.ts";
import { lobbyDependencies, newLobby, temporaryFolder } from "./helpers.ts";
import { LOW_EFFORT_ROUTE, result } from "./scripts.ts";

export const CHAT: string = "web:1";
export const nodeCommandJson = (code: string): string =>
  JSON.stringify([process.execPath.replaceAll("\\", "/"), "-e", code]);
export const PASSING_CHECKS_TOML: string = `[checks.tests]\nrun = ${nodeCommandJson("0")}\n`;
export const AUTO_APPROVE_TOML: string = `auto_approve_change = true\n${PASSING_CHECKS_TOML}`;

export interface Shell {
  run?: () => void;
  background?: boolean;
  denied?: boolean;
  later?: () => void;
}

export class ScriptedWriter extends FakeBrain {
  script: Record<string, string> | null = {};
  after: Record<string, string> = {};
  hang: boolean = false;
  shells: Shell[] = [];
  readonly hanging: PromiseWithResolvers<void> = Promise.withResolvers<void>();
  cost: number = 0;
  readonly asked: string[] = [];
  readonly refused: string[] = [];
  readonly repo: string;

  constructor(repo: string) {
    super();
    this.repo = repo;
  }

  private write(request: BrainRequest, files: Record<string, string>): void {
    for (const [relativePath, text] of Object.entries(files)) {
      const file = path.join(request.cwd, relativePath);
      const refusal = request.hooks.beforeWrite?.(file) ?? null;
      if (refusal !== null) {
        this.refused.push(refusal);
        continue;
      }
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
  }

  private async runShells(request: BrainRequest): Promise<void> {
    for (const [index, shell] of this.shells.splice(0).entries()) {
      const id = `shell-${index}`;
      await request.hooks.watchShell?.before(id, { isBackground: shell.background === true });
      if (shell.denied !== true) shell.run?.();
      await request.hooks.watchShell?.after(id);
      shell.later?.();
    }
  }

  override async run(
    request: BrainRequest,
    trace?: Parameters<FakeBrain["run"]>[1],
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (this.script === null) return super.run(request, trace, signal);
    if (!request.claudeCode) {
      return result("s-r", "", LOW_EFFORT_ROUTE);
    }
    this.asked.push(request.instruction);
    this.write(request, this.script);
    this.script = {};
    await this.runShells(request);
    if (this.hang) {
      this.hanging.resolve();
      await untilAborted(Promise.withResolvers<never>().promise, signal);
    }
    await request.hooks.beforeStop?.({ wroteFile: true });
    this.write(request, this.after);
    this.after = {};
    return newBrainResult({ sessionId: "s-dev", text: "done", costUsd: this.cost });
  }
}

export interface WriterLobby {
  repo: string;
  brain: ScriptedWriter;
  human: FakeChatHumans;
  orchestrator: Orchestrator;
  changes: Changes;
  approvals: Approvals;
  lobby: Lobby;
  turn: (files: Record<string, string>, cost?: number, text?: string) => Promise<void>;
  put: (relativePath: string, text: string) => void;
  read: (relativePath: string) => string;
  database: string;
  state: string;
}

export interface WriterLobbyOptions {
  readonly toml?: string;
  readonly memory?: ChangeMemory | null;
}

export function writerLobby({ toml = "", memory = null }: WriterLobbyOptions = {}): WriterLobby {
  const temporary = temporaryFolder();
  const repo = path.join(temporary, "repo");
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  if (toml) writeFileSync(path.join(repo, CHECKS_FILE), toml, "utf-8");
  const brain = new ScriptedWriter(repo);
  const human = new FakeChatHumans();
  const sessions = new InMemorySessionStore();
  const orchestrator = new Orchestrator(
    new EventStore(),
    brain,
    sessions,
    human,
    null,
    lobbyDependencies(),
  );
  const database = path.join(temporary, "events.db");
  const state = path.join(temporary, "state");
  const changes = new Changes({
    databaseFile: database,
    stateDir: state,
    repoDir: repo,
    host: human,
    refusal: NEVER_REFUSED,
    memory,
  });
  const approvals = new Approvals(human);
  const lobby = newLobby(orchestrator, brain, sessions, human, {
    ...lobbyDependencies(),
    cwd: repo,
    changes,
    approvals,
  });
  const turn = async (
    files: Record<string, string>,
    cost: number = 0,
    text: string = "do it",
  ): Promise<void> => {
    brain.script = files;
    brain.cost = cost;
    await lobby.say(text, { chat: CHAT }).promise;
    await orchestrator.waitIdle();
  };
  const put = (relativePath: string, text: string): void => {
    mkdirSync(path.dirname(path.join(repo, relativePath)), { recursive: true });
    writeFileSync(path.join(repo, relativePath), text);
  };
  const read = (relativePath: string): string =>
    readFileSync(path.join(repo, relativePath), "utf-8");
  return {
    repo,
    brain,
    human,
    orchestrator,
    changes,
    approvals,
    lobby,
    turn,
    put,
    read,
    database,
    state,
  };
}
