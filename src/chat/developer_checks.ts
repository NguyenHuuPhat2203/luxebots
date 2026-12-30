import type { AgentAssignment, RequestAccess, RequestHooks, StopContext } from "../core/domain.ts";
import type { CheckResult } from "../core/flow.ts";
import { chatHolder } from "../orchestrator/conductor.ts";
import type { Orchestrator } from "../orchestrator/orchestrator.ts";
import type { JobUpdate } from "../repo/checks.ts";
import * as checks from "../repo/checks.ts";
import { fingerprint } from "../repo/repo.ts";
import type { Trust } from "../repo/trust.ts";
import type { Changes } from "./changes.ts";
import { type Host, turnChecks } from "./turn_checks.ts";

export interface DeveloperCheckDependencies {
  readonly orchestrator: Pick<Orchestrator, "runChecks">;
  readonly trust: Pick<Trust, "refusal"> | null;
  readonly changes: Pick<Changes, "files" | "checked"> | null;
  readonly human: {
    notify(chat: string, text: string): Promise<void>;
    job(chat: string, job: JobUpdate): void;
  };
}

export interface CheckRequest {
  readonly task: AgentAssignment;
  readonly ask: NonNullable<RequestAccess["canUseTool"]>;
  readonly signal: AbortSignal;
  readonly beforeCommands: () => Promise<void>;
}

export interface StopCheck {
  readonly beforeStop: NonNullable<RequestHooks["beforeStop"]>;
  noteFileWrite(): void;
  settled(): Promise<void>;
}

const reportedWhenAwaited = (promise: Promise<unknown>): void => {
  promise.catch(() => {});
};

export class DeveloperChecks {
  private readonly dependencies: DeveloperCheckDependencies;

  constructor(dependencies: DeveloperCheckDependencies) {
    this.dependencies = dependencies;
  }

  prepare(request: CheckRequest): StopCheck | null {
    const { task, signal } = request;
    if (checks.fileOf(task.cwd) === null) return null;
    let isFingerprintPending = true;
    let wroteWhilePending = false;
    const start = fingerprint(task.cwd).finally(() => {
      isFingerprintPending = false;
    });
    reportedWhenAwaited(start);
    let check: ((context: StopContext) => Promise<string | null>) | null = null;
    return {
      beforeStop: async (context: StopContext): Promise<string | null> => {
        const atStart = await start;
        check ??= turnChecks(
          task.cwd,
          wroteWhilePending ? null : atStart,
          this.hostFor(request),
          signal,
        );
        return check(context);
      },
      noteFileWrite: (): void => {
        if (isFingerprintPending) wroteWhilePending = true;
      },
      settled: async (): Promise<void> => {
        await start;
      },
    };
  }

  private hostFor({ task, ask, signal, beforeCommands }: CheckRequest): Host {
    const { orchestrator, changes, human, trust } = this.dependencies;
    const chat = task.channel;
    return {
      refusal: trust?.refusal ?? checks.NEVER_REFUSED,
      notify: (text: string): Promise<void> => human.notify(chat, text),
      allowed: (declared: checks.Checks, commandSignal?: AbortSignal): Promise<string | null> => {
        const lines = [...declared.commands].map(
          ([name, { argv }]) => `${name}: ${argv.join(" ")}`,
        );
        return ask("checks", { command: lines.join("\n") }, commandSignal ?? signal, "exec");
      },
      run: async (
        declared: checks.Checks,
        before: checks.TakenFingerprint,
        commandSignal?: AbortSignal,
      ): Promise<CheckResult[]> => {
        await beforeCommands();
        return orchestrator.runChecks(task.cwd, declared, {
          before,
          signal: commandSignal,
          report: (job: JobUpdate): void => human.job(chat, job),
          holder: chatHolder(chat),
          say: (text: string): Promise<void> => human.notify(chat, text),
        });
      },
      files: (): readonly string[] => changes?.files(chat) ?? [],
      checked: (results: CheckResult[]): void => changes?.checked(chat, results),
    };
  }
}
