/**
 * The repo's checks at the end of a chat developer's turn: what its `before_stop` asks before
 * the turn may end. Red sends the developer back with the output, a few times; how it ended is
 * said in the chat. The lobby gives it the chat's side (`Host`); it knows no lobby.
 */

import { type CheckResult, checksFileIn, text as checksText } from "../core/flow.ts";
import * as checks from "../repo/checks.ts";
import { fingerprint } from "../repo/repo.ts";
import { InvalidValueError } from "../std/compat.ts";

/**
 * A developer's turn whose change fails the repo's checks goes back to it this many times
 * before it may end red (a flow's coder: `Limits.max_check_rounds`).
 */
const CHECK_ROUNDS = 3;

const red = (n: number): string =>
  `The repo's checks fail after your change (round ${n} of ${CHECK_ROUNDS}). Fix the code so they` +
  " pass; do not weaken, skip or delete a check.\n";

/**
 * What differs between two runs of the same failure: how long it took, an object's address.
 * `\b` and `\d` of Python are Unicode-aware (R12).
 */
const WORD = "[\\p{L}\\p{N}_]";
const NOISE = new RegExp(
  `(?<!${WORD})\\p{Nd}+(\\.\\p{Nd}+)?\\s?(ms|s|sec|seconds?)(?!${WORD})|(?<!${WORD})0x[0-9a-fA-F]+(?!${WORD})`,
  "gu",
);

/** The chat the turn runs in, as the checks need it. */
export interface Host {
  /** Say `text` in the chat. */
  notify(text: string): Promise<void>;
  /**
   * Before the declared checks run: null lets them, a text is why they do not. They execute
   * what the turn wrote, so whoever is asked before a command is asked before them.
   */
  allowed(declared: checks.Checks, signal?: AbortSignal): Promise<string | null>;
  /** Run the declared checks (the project runs one set at a time) and report them as jobs of the chat. */
  run(declared: checks.Checks, signal?: AbortSignal): Promise<CheckResult[]>;
  /** The files of the chat's open change. */
  files(): readonly string[];
  /** The results of a round, for the chat's change. */
  checked(results: CheckResult[]): void;
}

/**
 * The developer's `before_stop` in `cwd`: once its turn changed the repo (its git fingerprint
 * moved from `start`; outside git: a file tool wrote), the repo's declared checks run. Red
 * sends it back with their output, `CHECK_ROUNDS` times or until the same failure comes twice;
 * how it ended is said in the chat. None runs while the chat's open change edits the checks
 * file (a human reads a command before it runs, as at a feature's change gate), when the file
 * does not load, or when `host.allowed` says no: the chat is told why, once.
 */
export function turnChecks(
  cwd: string,
  start: string | null,
  host: Host,
  signal?: AbortSignal,
): (edited: boolean) => Promise<string | null> {
  let rounds = 0;
  let last = "";
  let seen = start;
  let passed = false;
  let told = ""; // why the checks did not run, as last said: said once
  const skip = async (why: string): Promise<null> => {
    if (why !== told) await host.notify(`checks not run: ${why}`);
    told = why;
    return null;
  };

  return async (edited) => {
    const now = await fingerprint(cwd);
    const changed = now !== null ? now !== seen : edited && !passed;
    if (!changed) return null;
    const own = checksFileIn(host.files());
    if (own !== null) {
      return skip(`this change edits ${own}; once it is approved, the next change runs them`);
    }
    let declared: checks.Checks;
    try {
      declared = checks.load(cwd);
    } catch (e) {
      if (!(e instanceof InvalidValueError)) throw e;
      return skip(e.message); // the human's to fix: not this turn's, in passing
    }
    if (declared.commands.size === 0) return null;
    const refused = await host.allowed(declared, signal);
    if (refused !== null) return skip(refused);
    const results = await host.run(declared, signal);
    host.checked(results);
    const failed = results.filter((c) => c.ok === false).map((c) => c.name);
    if (failed.length === 0) {
      seen = now;
      passed = true;
      const ran = results.filter((c) => c.ok === true).map((c) => c.name);
      const gone = results.filter((c) => c.ok === null).map((c) => c.name);
      let said = `checks passed: ${ran.join(", ") || "-"}`;
      said += gone.length > 0 ? `; not run: ${gone.join(", ")}` : "";
      await host.notify(said);
      return null;
    }
    const out = checksText(results.filter((c) => c.ok === false));
    rounds += 1;
    const same = out.replace(NOISE, "#") === last.replace(NOISE, "#");
    if (same || rounds > CHECK_ROUNDS) {
      const why = same ? "the same failure twice" : `after ${CHECK_ROUNDS} rounds`;
      await host.notify(`checks still failing (${why}): ${failed.join(", ")}`);
      return null;
    }
    last = out;
    return red(rounds) + out;
  };
}
