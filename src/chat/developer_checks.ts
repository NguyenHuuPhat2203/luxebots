import type { AgentAssignment, RequestAccess, RequestHooks, StopContext } from "../core/domain.ts";
import type { CheckResult } from "../core/flow.ts";
import { chatHolder } from "../orchestrator/conductor.ts";
import type { Orchestrator } from "../orchestrator/orchestrator.ts";
import type { JobUpdate } from "../repo/checks.ts";
import * as checks from "../repo/checks.ts";
import { fingerprint, workingTreeId } from "../repo/repo.ts";
import type { Trust } from "../repo/trust.ts";
import type { Changes } from "./changes.ts";
import { type Host, type TakenStart, turnChecks } from "./turn_checks.ts";

export interface DeveloperCheckDependencies {
  readonly orchestrator: Pick<Orchestrator, "runChecks">;
  readonly trust: Pick<Trust, "refusal" | "installedChecks"> | null;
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
    if (checks.fileOf(task.cwd) === null && this.installed() === "") return null;
    let isFingerprintPending = true;
    let wroteWhilePending = false;
    const start = Promise.all([fingerprint(task.cwd), this.treeAtStart(task.cwd)]).finally(() => {
      isFingerprintPending = false;
    });
    reportedWhenAwaited(start);
    let check: ((context: StopContext) => Promise<string | null>) | null = null;
    return {
      beforeStop: async (context: StopContext): Promise<string | null> => {
        const [atStart, tree] = await start;
        check ??= turnChecks({
          cwd: task.cwd,
          fingerprint: wroteWhilePending ? null : atStart,
          tree: wroteWhilePending ? null : tree,
          host: this.hostFor(request),
          signal,
        });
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

  private refusal(): checks.ChecksRefusal {
    return this.dependencies.trust?.refusal ?? checks.NEVER_REFUSED;
  }

  private installed(): string {
    return this.dependencies.trust?.installedChecks ?? "";
  }

  private async treeAtStart(cwd: string): Promise<string | null> {
    const declared = checks.loadOrNone(cwd, {
      refusal: this.refusal(),
      installed: this.installed(),
    });
    const isComparing = [...(declared?.commands.values() ?? [])].some((command) => command.newOnly);
    return isComparing ? workingTreeId(cwd) : null;
  }

  private hostFor({ task, ask, signal, beforeCommands }: CheckRequest): Host {
    const { orchestrator, changes, human } = this.dependencies;
    const chat = task.channel;
    return {
      refusal: this.refusal(),
      installed: (): string => this.installed(),
      notify: (text: string): Promise<void> => human.notify(chat, text),
      allowed: (declared: checks.Checks, commandSignal?: AbortSignal): Promise<string | null> => {
        const lines = [...declared.commands].map(
          ([name, { argv }]) => `${name}: ${argv.join(" ")}`,
        );
        return ask("checks", { command: lines.join("\n") }, commandSignal ?? signal, "exec");
      },
      run: async (
        declared: checks.Checks,
        { before, since, signal: commandSignal }: TakenStart,
      ): Promise<CheckResult[]> => {
        await beforeCommands();
        return orchestrator.runChecks(task.cwd, declared, {
          before,
          since,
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
