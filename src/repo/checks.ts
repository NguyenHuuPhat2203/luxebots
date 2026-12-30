/**
 * What a repo declares for the harness, in `<repo>/.luxebots/checks.toml`: checks to run on
 * every change (its tests, its linter), how to start its app for QA, its flows (which steps a
 * feature runs and where a human signs), and what a human always looks at. The model neither
 * picks a command nor can skip it, and a change that edits this file always keeps its gate.
 *
 *     auto_approve_change = false   # true: a change whose checks all pass skips its gate
 *
 *     [checks.tests]
 *     run = "npm test"                            # or a list: ["npm", "test"]
 *     timeout = 300                               # seconds (default)
 *
 *     [staging]                                   # the app, started for each QA run
 *     run = "npm run dev"
 *     url = "http://127.0.0.1:5173"               # QA's browser stays on this origin
 *     timeout = 60                                # seconds for the url to answer (default)
 *     env = { APP_USER = "test" }                 # added to the environment
 *
 *     [flows.hotfix]                              # started with `/flow hotfix <request>`;
 *     about = "an urgent small fix"               # `[flows.default]` replaces the built-in flow
 *     steps = ["plan", "code", "qa"]              # of spec, plan, code, qa, security (in that
 *                                                 # order, whatever the list's); plan and code stay
 *     gates = ["plan", "done"]                    # of spec, plan, change, bugs, done; done stays
 *
 *     [change_gate]                               # a change waits for a human (green checks or
 *     paths = ["auth/", "migrations/**", ".env*"] # not) when it touches one of these (a bare
 *     max_files = 10                              # name: anywhere) or more files than this
 *
 * A command is run without a shell from the repo root (forward slashes; no pipes, no `&&`):
 * a program path inside the repo, or a name found on PATH.
 */
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CHECKS_FILE,
  type CheckResult,
  Flow,
  fnmatch,
  GATES,
  HoldRules,
  STEPS,
} from "../core/flow.ts";
import type { JobMsg, JobView } from "../core/wire.ts";
import { isAbort, sleep } from "../std/aio.ts";
import {
  errorText,
  InvalidValueError,
  isFile,
  type Json,
  pyRepr,
  resolveReal,
  unixNow,
  which,
} from "../std/compat.ts";
import { launch, outputFile, runToEnd, stopProcessTree } from "../std/proc.ts";
import { parseToml } from "../std/toml.ts";
import { fingerprint, safeRef, safeRemote } from "./repo.ts";
import { type OutputReader, reader } from "./widgets.ts";

/**
 * A check that passed is not run again on the same files for this long: what it reads
 * beyond the repo's files (installed packages, a database) may still change.
 */
const REUSE_S = 3600;
/** `[repo, name, argv]` as JSON -> (fingerprint, when (seconds, monotonic), output). */
const passedChecks = new Map<string, [string, number, string]>();
const TAIL = 2000; // characters of a failed check's output kept (the end: where the errors are)
const OK_TAIL = 300; // of a passed one's (its closing line: "23 passed in 1.2s")

export interface Staging {
  readonly argv: string[];
  readonly url: string;
  readonly env: Record<string, string>;
  readonly timeout: number;
}

export interface GitDecl {
  readonly base: string | null;
  readonly remote: string;
  readonly draft: boolean;
  readonly labels: readonly string[];
  readonly setup: readonly string[] | null;
  readonly setupTimeout: number;
}

export interface Checks {
  /** name -> (argv, seconds) */
  readonly commands: Map<string, [string[], number]>;
  readonly autoApproveChange: boolean;
  readonly staging: Staging | null;
  readonly flows: Map<string, Flow>;
  readonly holdRules: HoldRules;
  readonly git: GitDecl | null;
}

/** The declarations of a repo: what is not given is nothing declared. */
export function newChecks(init: Partial<Checks> = {}): Checks {
  return {
    commands: new Map(),
    autoApproveChange: false,
    staging: null,
    flows: new Map(),
    holdRules: new HoldRules(),
    git: null,
    ...init,
  };
}

/** The repo's app did not come up. */
export class StagingError extends Error {
  override name = "StagingError";
}

/** `shlex.split(s)` (POSIX rules): spaces split, quotes and backslashes group. */
export function shlexSplit(s: string): string[] {
  const out: string[] = [];
  let word: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (/\s/.test(c)) {
      if (word !== null) out.push(word);
      word = null;
    } else if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) throw new InvalidValueError("No closing quotation");
      word = (word ?? "") + s.slice(i + 1, end);
      i = end;
    } else if (c === '"') {
      let part = "";
      for (i++; ; i++) {
        if (i >= s.length) throw new InvalidValueError("No closing quotation");
        if (s[i] === '"') break;
        if (s[i] === "\\" && i + 1 < s.length && '"\\'.includes(s[i + 1])) i++;
        part += s[i];
      }
      word = (word ?? "") + part;
    } else if (c === "\\") {
      if (i + 1 >= s.length) throw new InvalidValueError("No escaped character");
      word = (word ?? "") + s[++i];
    } else {
      word = (word ?? "") + c;
    }
  }
  if (word !== null) out.push(word);
  return out;
}

function argvOf(runValue: unknown): string[] {
  let argv: string[];
  if (Array.isArray(runValue)) argv = runValue.map(String);
  else if (typeof runValue === "string") argv = shlexSplit(runValue);
  else
    throw new InvalidValueError(`run: a command string or a list, not ${JSON.stringify(runValue)}`);
  if (argv.length === 0) throw new InvalidValueError("empty command");
  return argv;
}

function tomlTable(x: unknown, what: string): Json {
  if (typeof x !== "object" || x === null || Array.isArray(x)) {
    throw new InvalidValueError(`${what} is not a table`);
  }
  return x as Json;
}

function list(x: unknown, what: string): unknown[] {
  if (!Array.isArray(x)) throw new InvalidValueError(`${what} is not a list`);
  return x;
}

function flow(name: string, d: Json): Flow {
  const steps = list(d.steps ?? [...STEPS], `flow ${name}: steps`);
  const gates = list(d.gates ?? [...GATES], `flow ${name}: gates`);
  for (const [what, picked, known] of [
    ["step", steps, STEPS],
    ["gate", gates, GATES],
  ] as const) {
    const bad = picked.find((x) => !(known as readonly unknown[]).includes(x));
    if (bad !== undefined) {
      throw new InvalidValueError(
        `flow ${name}: unknown ${what} ${typeof bad === "string" ? pyRepr(bad) : String(bad)} (one of ${known.join(", ")})`,
      );
    }
  }
  if (!(steps.includes("plan") && steps.includes("code"))) {
    throw new InvalidValueError(`flow ${name}: steps must keep plan and code`);
  }
  if (!gates.includes("done")) {
    throw new InvalidValueError(
      `flow ${name}: gates must keep done, a human signs before a deploy`,
    );
  }
  return new Flow(
    STEPS.filter((s) => steps.includes(s)),
    GATES.filter((g) => gates.includes(g)),
    String(d.about ?? ""),
  );
}

/** `d[key]`, a number of seconds (TOML already gives a number); `fallback` when it is not there. */
function seconds(d: Json, key: string, what: string, fallback: number): number {
  const x = d[key] ?? fallback;
  if (typeof x !== "number" || !Number.isFinite(x)) {
    throw new InvalidValueError(`${what}.${key}: a number of seconds, not ${JSON.stringify(x)}`);
  }
  return x;
}

function changeGate(d: Json): HoldRules {
  const paths = d.paths ?? [];
  const most = d.max_files ?? null;
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string" && p !== "")) {
    throw new InvalidValueError("change_gate.paths: a list of path patterns");
  }
  for (const p of paths) {
    try {
      fnmatch("", p, false); // a pattern that cannot match would throw at every change
    } catch (e) {
      throw new InvalidValueError(`change_gate.paths: bad pattern ${pyRepr(p)}: ${errorText(e)}`);
    }
  }
  if (most !== null && !(typeof most === "number" && Number.isInteger(most) && most >= 1)) {
    throw new InvalidValueError("change_gate.max_files: a whole number of files, 1 or more");
  }
  return new HoldRules(paths, most);
}

function gitDecl(d: Json): GitDecl {
  let base: string | null = null;
  if (Object.hasOwn(d, "base")) {
    if (typeof d.base !== "string" || !safeRef(d.base.trim())) {
      throw new InvalidValueError("git.base: a valid non-empty branch name");
    }
    base = d.base.trim();
  }
  let remote = "origin";
  if (Object.hasOwn(d, "remote")) {
    if (typeof d.remote !== "string" || !safeRemote(d.remote.trim())) {
      throw new InvalidValueError("git.remote: a valid non-empty remote name");
    }
    remote = d.remote.trim();
  }
  let draft = false;
  if (Object.hasOwn(d, "draft")) {
    if (typeof d.draft !== "boolean") {
      throw new InvalidValueError("git.draft: true or false");
    }
    draft = d.draft;
  }
  let labels: string[] = [];
  if (Object.hasOwn(d, "labels")) {
    const raw = d.labels;
    if (!Array.isArray(raw) || !raw.every((x) => typeof x === "string" && x !== "")) {
      throw new InvalidValueError("git.labels: a list of strings");
    }
    labels = raw;
  }
  let setup: string[] | null = null;
  if (Object.hasOwn(d, "setup")) {
    try {
      setup = argvOf(d.setup);
    } catch (e) {
      if (e instanceof InvalidValueError) throw new InvalidValueError(`git.setup: ${e.message}`);
      throw e;
    }
  }
  const setupTimeout = seconds(d, "setup_timeout", "git", 300);
  if (setupTimeout <= 0) {
    throw new InvalidValueError("git.setup_timeout: a positive number of seconds");
  }
  return { base, remote, draft, labels, setup, setupTimeout };
}

/** The checks file the repo has (`FILE`), repo-relative; null: none. */
export function fileOf(repo: string): string | null {
  return isFile(path.join(repo, CHECKS_FILE)) ? CHECKS_FILE : null;
}

/** repo -> why its checks file may not be used now, or null (see `guard`). */
const guards = new Map<string, () => string | null>();

/**
 * From now on `load` asks `why` before it reads `repo`'s checks file. A text means the file is
 * not one its human has read (the repo is not trusted, or the file changed since): `load`
 * raises it as a ValueError, as for a file that does not parse, so nothing it declares counts.
 * Every line of the file is a command or decides where a human signs.
 */
export function guard(repo: string, why: () => string | null): void {
  guards.set(resolveReal(repo), why);
}

/** What the repo declares; none when it has no file. A broken file raises ValueError, and so does one its `guard` refuses. */
export function load(repo: string): Checks {
  const label = fileOf(repo);
  if (label === null) return newChecks();
  const refused = guards.get(resolveReal(repo))?.() ?? null;
  if (refused !== null) throw new InvalidValueError(`${label}: ${refused}`);
  let d: Json;
  const commands = new Map<string, [string[], number]>();
  const flows = new Map<string, Flow>();
  let staging: Staging | null = null;
  let gate: HoldRules;
  let git: GitDecl | null = null;
  try {
    d = parseToml(readFileSync(path.join(repo, label), "utf-8"));
    for (const [name, c] of Object.entries(tomlTable(d.checks ?? {}, "checks"))) {
      const t = tomlTable(c, `checks.${name}`);
      if (!Object.hasOwn(t, "run")) throw new InvalidValueError(`checks.${name}: no run`);
      commands.set(name, [argvOf(t.run), seconds(t, "timeout", `checks.${name}`, 300)]);
    }
    const s = tomlTable(d.staging ?? {}, "staging");
    if (Object.keys(s).length > 0) {
      if (!Object.hasOwn(s, "run")) throw new InvalidValueError("staging: no run");
      if (!Object.hasOwn(s, "url")) throw new InvalidValueError("staging: no url");
      const env = Object.fromEntries(
        Object.entries(tomlTable(s.env ?? {}, "staging.env")).map(([k, v]) => [k, String(v)]),
      );
      staging = {
        argv: argvOf(s.run),
        url: String(s.url),
        env,
        timeout: seconds(s, "timeout", "staging", 60),
      };
    }
    for (const [name, f] of Object.entries(tomlTable(d.flows ?? {}, "flows"))) {
      flows.set(name, flow(name, tomlTable(f, `flow ${name}`)));
    }
    gate = changeGate(tomlTable(d.change_gate ?? {}, "change_gate"));
    if (Object.hasOwn(d, "git")) git = gitDecl(tomlTable(d.git, "git"));
  } catch (e) {
    if (e instanceof InvalidValueError) throw new InvalidValueError(`${label}: ${e.message}`);
    throw e;
  }
  return {
    commands,
    autoApproveChange: d.auto_approve_change === true,
    staging,
    flows,
    holdRules: gate,
    git,
  };
}

/** What the repo declares, or null when its file is broken: for a caller that goes on without checks. */
export function loadOrNone(repo: string): Checks | null {
  try {
    return load(repo);
  } catch (e) {
    if (e instanceof InvalidValueError) return null;
    throw e;
  }
}

/**
 * `name` as something to execute: a file in the repo (Windows: also .exe/.cmd/.bat),
 * else a program on PATH. A child's cwd does not move where Windows looks for it.
 */
export function program(repo: string, name: string): string | null {
  if (name.includes("/") || name.includes("\\")) {
    for (const ext of ["", ".exe", ".cmd", ".bat"]) {
      const p = path.resolve(repo, name + ext);
      if (isFile(p)) return p;
    }
    return null;
  }
  return which(name);
}

/** What a check tells of itself while it runs: a `JobMsg` as the channel adds its own id and the row's. */
export type JobUpdate = Omit<JobMsg, "type" | "channel" | "id">;

const JOB_EVERY_S = 1; // a running check says its view changed at most this often

/** One check as a job: `running` once, `update` as its output grows, then `end` with its last word. */
class CheckJob {
  private readonly name: string;
  private readonly report: (j: JobUpdate) => void;
  private readonly out: OutputReader;
  private readonly id = randomUUID();
  private readonly started = unixNow();
  private said = "";
  private at = Number.NEGATIVE_INFINITY;
  private open = false; // the output so far ends in the middle of a line

  constructor(name: string, command: string, report: (j: JobUpdate) => void) {
    this.name = name;
    this.report = report;
    this.out = reader(command);
  }

  start(): void {
    this.tell("running", this.out.view());
  }

  /**
   * What the output printed since the last call ("": a tick, nothing new: a held-back change may go now).
   * Bound, so `exec` takes it as its `onOutput`.
   */
  readonly update = (text: string): void => {
    if (text !== "") {
      this.out.feed(text);
      this.open = !text.endsWith("\n");
    }
    const view = this.out.view();
    if (JSON.stringify(view) !== this.said && performance.now() / 1000 - this.at >= JOB_EVERY_S) {
      this.tell("running", view);
    }
  };

  /** It was not run: it passed on these same files, so there is nothing of its output to show. */
  reused(): void {
    this.tell("done", { stage: "not run again" });
  }

  /** Its output has ended: a last line with no newline counts too. */
  end(status: JobUpdate["status"], stage?: string): void {
    if (this.open) this.out.feed("\n");
    const view = this.out.view();
    this.tell(status, stage === undefined ? view : { ...view, stage });
  }

  private tell(status: JobUpdate["status"], view: JobView | null): void {
    const ended = status === "running" ? {} : { ended: unixNow() };
    this.report({
      job: this.id,
      kind: "check",
      label: this.name,
      status,
      started: this.started,
      ...ended,
      view,
    });
    this.said = JSON.stringify(view);
    this.at = performance.now() / 1000;
  }
}

/**
 * Every declared check, one after another (a failed one does not stop the next) ->
 * [{"name", "ok", "output"}]: `ok` null = could not be run (not the change's fault),
 * `output` = the end of what it printed. A check that passed on exactly these files (same
 * git fingerprint, within `REUSE_S`) is not run again: its result says so (`reused`).
 * A pass counts for reuse only when the files did not change while the checks ran.
 * `report` hears of each check as a job: started, its output read as it grows (at most once a
 * second), done, failed (could not run too) or cancelled (the run was stopped).
 */
export async function runChecks(
  repo: string,
  declared?: Checks,
  signal?: AbortSignal,
  report?: (j: JobUpdate) => void,
): Promise<CheckResult[]> {
  const before = await fingerprint(repo);
  const out: CheckResult[] = [];
  const ran: [string, string][] = [];
  for (const [name, [argv, limit]] of (declared ?? load(repo)).commands) {
    signal?.throwIfAborted();
    const key = JSON.stringify([path.resolve(repo), name, argv]);
    const hit = passedChecks.get(key);
    const now = performance.now() / 1000;
    const tracked = report ? new CheckJob(name, argv.join(" "), report) : null;
    if (before && hit && hit[0] === before && now - hit[1] < REUSE_S) {
      const said = `${hit[2]}\n(not run again: it passed on these same files)`;
      out.push({ name, ok: true, output: said.slice(-OK_TAIL), reused: true });
      tracked?.reused();
      continue;
    }
    const prog = program(repo, argv[0]);
    let ok: boolean;
    let said: string;
    let late: string | undefined; // what a check that ran out of time says as its stage
    tracked?.start();
    try {
      if (prog === null) throw new Error(`not found: ${argv[0]}`);
      const done = await runToEnd(prog, argv.slice(1), {
        cwd: repo,
        ms: limit * 1000,
        signal,
        onOutput: tracked?.update,
      });
      ok = done.code === 0;
      said = done.output.trim();
    } catch (e) {
      if (isAbort(e)) {
        tracked?.end("cancelled");
        throw e;
      }
      if ((e as Error).name !== "TimeoutError") {
        const why = `could not run: ${errorText(e)}`;
        out.push({ name, ok: null, output: why });
        tracked?.end("failed", why);
        continue;
      }
      ok = false;
      said = `timed out after ${limit}s`;
      late = said;
    }
    tracked?.end(ok ? "done" : "failed", late);
    out.push({ name, ok, output: said.slice(-(ok ? OK_TAIL : TAIL)) });
    passedChecks.delete(key);
    if (ok) ran.push([key, out[out.length - 1].output]);
  }
  if (before && ran.length > 0 && (await fingerprint(repo)) === before) {
    for (const [key, said] of ran) passedChecks.set(key, [before, performance.now() / 1000, said]);
  }
  return out;
}

/** Whether something answers at `url` (an error page is an answer), never through a proxy. */
async function answers(url: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const limit = AbortSignal.timeout(1000);
    const res = await fetch(url, { signal: signal ? AbortSignal.any([limit, signal]) : limit });
    await res.body?.cancel();
  } catch {
    return false;
  }
  return true;
}

/**
 * The repo's app, running for as long as `body` does: started with the declared
 * command, `body` entered once its url answers. Raises StagingError when it does not come up,
 * or when something else already answers there (QA would test the wrong app).
 * `signal` aborting ends the wait for the app (and stops it) with an abort error.
 * (Python's `async with serve(...)`: the block is the function `body`.)
 */
export async function serve<T>(
  repo: string,
  s: Staging,
  body: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  if (await answers(s.url, signal))
    throw new StagingError(`something already answers at ${s.url}: stop it first`);
  const prog = program(repo, s.argv[0]);
  if (prog === null) throw new StagingError(`not found: ${s.argv[0]}`);
  const said = outputFile();
  try {
    let proc: ChildProcess;
    try {
      proc = await launch(prog, s.argv.slice(1), {
        cwd: repo,
        env: { ...process.env, ...s.env },
        stdio: ["ignore", said.fd, said.fd],
      });
    } catch (e) {
      throw new StagingError(`could not run: ${errorText(e)}`);
    }
    try {
      const deadline = performance.now() / 1000 + s.timeout;
      while (!(await answers(s.url, signal))) {
        signal?.throwIfAborted();
        const gone = proc.exitCode !== null || proc.signalCode !== null;
        if (gone || performance.now() / 1000 > deadline) {
          const tail = said.read().trim().slice(-OK_TAIL);
          const why = gone
            ? `exited with code ${proc.exitCode ?? proc.signalCode}`
            : `no answer at ${s.url} after ${s.timeout}s`;
          throw new StagingError(why + (tail !== "" ? `: ${tail}` : ""));
        }
        await sleep(300, signal);
      }
      return await body();
    } finally {
      await stopProcessTree(proc);
    }
  } finally {
    said.dispose();
  }
}
