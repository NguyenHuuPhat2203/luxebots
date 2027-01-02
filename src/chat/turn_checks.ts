import type { StopContext } from "../core/domain.ts";
import { type CheckResult, checksFileIn, checksText } from "../core/flow.ts";
import * as checks from "../repo/checks.ts";
import { fingerprint, repoConfigRefusal } from "../repo/repo.ts";
import { InvalidValueError } from "../std/errors.ts";

const CHECK_ROUNDS = 3;

const redRoundPrompt = (round: number): string =>
  `The repo's checks fail after your change (round ${round} of ${CHECK_ROUNDS}). Fix the code so they` +
  " pass; do not weaken, skip or delete a check.\n";

const WORD = "[\\p{L}\\p{N}_]";
const NOISE = new RegExp(
  `(?<!${WORD})\\p{Nd}+(\\.\\p{Nd}+)?\\s?(ms|s|sec|seconds?)(?!${WORD})|(?<!${WORD})0x[0-9a-fA-F]+(?!${WORD})`,
  "gu",
);

export interface TakenStart {
  readonly before: checks.TakenFingerprint;
  readonly since: string | null;
  readonly signal?: AbortSignal;
}

export interface TurnStart {
  readonly cwd: string;
  readonly fingerprint: string | null;
  readonly tree: string | null;
  readonly host: Host;
  readonly signal?: AbortSignal;
}

export interface Host {
  notify(text: string): Promise<void>;
  allowed(declared: checks.Checks, signal?: AbortSignal): Promise<string | null>;
  run(declared: checks.Checks, taken: TakenStart): Promise<CheckResult[]>;
  readonly refusal: checks.ChecksRefusal;
  installed(): string;
  files(): readonly string[];
  checked(results: CheckResult[]): void;
}

type Declared = { checks: checks.Checks } | { skipReason: string } | null;

class TurnChecks {
  private readonly cwd: string;
  private readonly since: string | null;
  private readonly host: Host;
  private readonly signal: AbortSignal | undefined;
  private rounds: number = 0;
  private lastOutput: string = "";
  private lastPassedFingerprint: string | null;
  private hasPassed: boolean = false;
  private lastSkipReason: string = "";
  private lastUnreadReason: string = "";

  constructor({ cwd, fingerprint: start, tree, host, signal }: TurnStart) {
    this.cwd = cwd;
    this.since = tree;
    this.lastPassedFingerprint = start;
    this.host = host;
    this.signal = signal;
  }

  async beforeStop({ wroteFile }: StopContext): Promise<string | null> {
    const now: string | null = await fingerprint(this.cwd);
    if (now === null) await this.sayWhyGitIsNotRead();
    const taken: checks.TakenFingerprint = { value: now, takenAtMs: performance.now() };
    const isChanged: boolean =
      now !== null ? now !== this.lastPassedFingerprint : wroteFile && !this.hasPassed;
    if (!isChanged) return null;
    const declared: Declared = this.declaredChecks();
    if (declared === null) return null;
    if ("skipReason" in declared) return this.skip(declared.skipReason);
    const refused: string | null = await this.host.allowed(declared.checks, this.signal);
    if (refused !== null) return this.skip(refused);
    const results: CheckResult[] = await this.host.run(declared.checks, {
      before: taken,
      since: this.since,
      signal: this.signal,
    });
    this.host.checked(results);
    if (results.some((result) => result.ok === false)) return this.sendBack(results);
    this.lastPassedFingerprint = now;
    this.hasPassed = true;
    await this.host.notify(passedSummary(results));
    return null;
  }

  private declaredChecks(): Declared {
    const edited: string | null = checksFileIn(this.host.files());
    if (edited !== null) {
      return {
        skipReason: `this change edits ${edited}; once it is approved, the next change runs them`,
      };
    }
    try {
      const declared: checks.Checks = checks.load(this.cwd, {
        refusal: this.host.refusal,
        installed: this.host.installed(),
      });
      return declared.commands.size === 0 ? null : { checks: declared };
    } catch (error) {
      if (!(error instanceof InvalidValueError)) throw error;
      return { skipReason: error.message };
    }
  }

  private async sayWhyGitIsNotRead(): Promise<void> {
    const why: string | null = await repoConfigRefusal(this.cwd);
    if (why === null || why === this.lastUnreadReason) return;
    this.lastUnreadReason = why;
    await this.host.notify(`git is not read in this folder: ${why}`);
  }

  private async skip(why: string): Promise<null> {
    if (why !== this.lastSkipReason) await this.host.notify(`checks not run: ${why}`);
    this.lastSkipReason = why;
    return null;
  }

  private async sendBack(results: CheckResult[]): Promise<string | null> {
    const failed: CheckResult[] = results.filter((result) => result.ok === false);
    const output: string = checksText(failed);
    this.rounds += 1;
    const isSame: boolean = output.replace(NOISE, "#") === this.lastOutput.replace(NOISE, "#");
    if (isSame || this.rounds > CHECK_ROUNDS) {
      const why: string = isSame ? "the same failure twice" : `after ${CHECK_ROUNDS} rounds`;
      const names: string = failed.map((result) => result.name).join(", ");
      await this.host.notify(`checks still failing (${why}): ${names}`);
      return null;
    }
    this.lastOutput = output;
    return redRoundPrompt(this.rounds) + output;
  }
}

function passedSummary(results: CheckResult[]): string {
  const namesWhere = (ok: boolean | null): string[] =>
    results.filter((result) => result.ok === ok).map((result) => result.name);
  const gone: string[] = namesWhere(null);
  const skipped: string = gone.length > 0 ? `; not run: ${gone.join(", ")}` : "";
  return `checks passed: ${namesWhere(true).join(", ") || "-"}${skipped}`;
}

export function turnChecks(start: TurnStart): (context: StopContext) => Promise<string | null> {
  const turn = new TurnChecks(start);
  return (context: StopContext): Promise<string | null> => turn.beforeStop(context);
}
