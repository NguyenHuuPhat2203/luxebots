/** What the tests of a chat's changes share: a developer that writes files as a script, and a lobby over it. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { IT } from "../../src/agents/roster.ts";
import { FakeBrain } from "../../src/brains/brain.ts";
import { InMemorySessionStore } from "../../src/brains/sessions.ts";
import { Approvals } from "../../src/chat/approvals.ts";
import { type ChangeMemory, Changes } from "../../src/chat/changes.ts";
import { FakeChatHumans } from "../../src/chat/humans.ts";
import { type BrainRequest, type BrainResult, newBrainResult } from "../../src/core/domain.ts";
import { CHECKS_FILE } from "../../src/core/flow.ts";
import { Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import { EventStore } from "../../src/orchestrator/store.ts";
import { untilAborted } from "../../src/std/aio.ts";
import { lobbyDeps, newLobby, tmpDir } from "./helpers.ts";

export const CHAT = "web:1";
const ROUTE = {
  department: IT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};
export const nodeCommandJson = (code: string) =>
  JSON.stringify([process.execPath.replaceAll("\\", "/"), "-e", code]);
export const GREEN = `[checks.tests]\nrun = ${nodeCommandJson("0")}\n`;
export const AUTO = `auto_approve_change = true\n${GREEN}`;

/**
 * A shell command of the developer: `run` changes the repo; `background`: it goes on after its
 * call returns; `denied`: it never runs; `later`: what happens in the repo after the call returned.
 */
export interface Shell {
  run?: () => void;
  background?: boolean;
  denied?: boolean;
  later?: () => void;
}

/**
 * The chat's developer as a script: each turn writes `script`, in the folder it runs in, the way Claude Code's file tools
 * do (`before_write`, then the write), runs its Stop hook, then writes `after` (a file written
 * once the checks have run). `hang`: it waits to be stopped. `script` null: a scripted
 * `FakeBrain` result, for the agents of a feature.
 */
export class ScriptedWriter extends FakeBrain {
  script: Record<string, string> | null = {};
  after: Record<string, string> = {};
  hang = false;
  /** its shell commands, made after `script` is written, each watched as Claude Code's Bash is */
  shells: Shell[] = [];
  readonly hanging = Promise.withResolvers<void>();
  cost = 0;
  /** what each developer turn was asked */
  readonly asked: string[] = [];
  /** why a write was refused (`before_write`): that file was left as it was */
  readonly refused: string[] = [];
  readonly repo: string;

  constructor(repo: string) {
    super();
    this.repo = repo;
  }

  private write(request: BrainRequest, files: Record<string, string>): void {
    for (const [rel, text] of Object.entries(files)) {
      const file = path.join(request.cwd, rel);
      const no = request.beforeWrite?.(file) ?? null;
      if (no !== null) {
        this.refused.push(no);
        continue;
      }
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
  }

  override async run(
    request: BrainRequest,
    trace?: Parameters<FakeBrain["run"]>[1],
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (this.script === null) return super.run(request, trace, signal);
    if (!request.claudeCode) {
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    }
    this.asked.push(request.instruction);
    this.write(request, this.script);
    this.script = {};
    for (const [i, s] of this.shells.splice(0).entries()) {
      const id = `shell-${i}`;
      await request.watchShell?.before(id, s.background === true);
      if (s.denied !== true) s.run?.();
      await request.watchShell?.after(id);
      s.later?.();
    }
    if (this.hang) {
      this.hanging.resolve();
      await untilAborted(Promise.withResolvers<never>().promise, signal);
    }
    await request.beforeStop?.(true);
    this.write(request, this.after);
    this.after = {};
    return newBrainResult({ sessionId: "s-dev", text: "done", costUsd: this.cost });
  }
}

/** A lobby over `Writer` in a repo, with the changes of its developer kept in a database of its own. */
export function writerLobby(toml = "", memory: ChangeMemory | null = null) {
  const tmp = tmpDir();
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  if (toml) writeFileSync(path.join(repo, CHECKS_FILE), toml, "utf-8");
  const brain = new ScriptedWriter(repo);
  const human = new FakeChatHumans();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
  const db = path.join(tmp, "events.db");
  const state = path.join(tmp, "state");
  const changes = new Changes(db, state, repo, human, memory);
  const approvals = new Approvals(human);
  const lobby = newLobby(orch, brain, sessions, human, {
    ...lobbyDeps(),
    cwd: repo,
    changes,
    approvals,
  });
  /** One developer turn that writes `files` (and `cost` USD), then waits for the work it set off. */
  const turn = async (files: Record<string, string>, cost = 0, text = "do it") => {
    brain.script = files;
    brain.cost = cost;
    await lobby.say(text, { chat: CHAT }).promise;
    await orch.waitIdle();
  };
  const put = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    writeFileSync(path.join(repo, rel), text);
  };
  const read = (rel: string) => readFileSync(path.join(repo, rel), "utf-8");
  return { repo, brain, human, orch, changes, approvals, lobby, turn, put, read, db, state };
}
