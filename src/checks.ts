/**
 * What a repo declares for the harness, in `<repo>/.luxebots/checks.toml` (a repo that has only
 * the older `<repo>/.hrstcrew/checks.toml` is read from that): checks to run on every change
 * (its tests, its linter), how to start its app for QA, its flows (which steps a feature runs
 * and where a human signs), and what a human always looks at. The model neither picks a command
 * nor can skip it, and a change that edits this file always keeps its gate.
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
import { type ChildProcess, execFile, type StdioOptions, spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { abortable, isAbort, sleep, timeout } from "./aio.ts";
import { ValueError, which } from "./compat.ts";
import { fingerprint } from "./repo.ts";
import { parseToml } from "./toml.ts";

export const FILE = ".luxebots/checks.toml";
/** The file hrstcrew's repos have: read when there is no `FILE`. */
const OLD_FILE = ".hrstcrew/checks.toml";
/**
 * A check that passed is not run again on the same files for this long: what it reads
 * beyond the repo's files (installed packages, a database) may still change.
 */
export const REUSE_S = 3600;
/** `[repo, name, argv]` as JSON -> (fingerprint, when (seconds, monotonic), output). */
const passed = new Map<string, [string, number, string]>();
const TAIL = 2000; // characters of a failed check's output kept (the end: where the errors are)
const OK_TAIL = 300; // of a passed one's (its closing line: "23 passed in 1.2s")

export interface Staging {
  readonly argv: string[];
  readonly url: string;
  readonly env: Record<string, string>;
  readonly timeout: number;
}

export const STEPS = ["spec", "plan", "code", "qa", "security"] as const; // of the gated flow, in the order they run
export const GATES = ["spec", "plan", "change", "bugs", "done"] as const; // where a human signs

/** Which steps of the gated flow a feature runs, and at which gates a human signs. */
export class Flow {
  readonly steps: readonly string[];
  readonly gates: readonly string[];
  readonly about: string;

  constructor(steps: readonly string[] = STEPS, gates: readonly string[] = GATES, about = "") {
    this.steps = steps;
    this.gates = gates;
    this.about = about;
  }

  toString(): string {
    const said = `${this.steps.join(" → ")}; a human signs at ${this.gates.join(", ")}`;
    return this.about !== "" ? `${said} (${this.about})` : said;
  }
}

/** Python's `fnmatch.fnmatch`: `*` crosses folders; Windows ignores case, as `normcase` does. */
function fnmatch(name: string, pattern: string): boolean {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") {
      re += ".*";
    } else if (c === "?") {
      re += ".";
    } else if (c === "[") {
      let j = i + 1;
      if (pattern[j] === "!") j++;
      if (pattern[j] === "]") j++;
      while (j < pattern.length && pattern[j] !== "]") j++;
      if (j >= pattern.length) {
        re += "\\[";
      } else {
        let set = pattern.slice(i + 1, j).replaceAll("\\", "\\\\");
        set = set[0] === "!" ? `^${set.slice(1)}` : set[0] === "^" ? `\\${set}` : set;
        re += `[${set}]`;
        i = j;
      }
    } else {
      re += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`, process.platform === "win32" ? "is" : "s").test(name);
}

/**
 * A pattern without a slash matches a file's name in any folder; one with a slash the
 * path from the repo root, `*` crossing folders (a trailing slash: all below it, a leading
 * `**` + `/`: also at the root).
 */
function matches(file: string, pattern: string): boolean {
  const norm = file.replaceAll("\\", "/");
  if (!pattern.includes("/")) return fnmatch(norm.slice(norm.lastIndexOf("/") + 1), pattern);
  const p = pattern.endsWith("/") ? `${pattern}**` : pattern;
  return fnmatch(norm, p) || (p.startsWith("**/") && fnmatch(norm, p.slice(3)));
}

/**
 * What keeps a coder's change at its gate for a human, even when its checks pass and
 * the repo lets green changes through, or its flow keeps no change gate.
 */
export class ChangeGate {
  readonly paths: readonly string[];
  readonly max_files: number | null;

  constructor(paths: readonly string[] = [], max_files: number | null = null) {
    this.paths = paths;
    this.max_files = max_files;
  }

  /** Why a change of these repo-relative files waits for a human; empty: nothing. */
  held(files: string[]): string[] {
    const out: string[] = [];
    for (const f of files) {
      const hit = this.paths.find((p) => matches(f, p));
      if (hit !== undefined) out.push(`touches ${f} (${hit})`);
    }
    if (this.max_files !== null && files.length > this.max_files) {
      out.push(`changes ${files.length} files (more than ${this.max_files})`);
    }
    return out;
  }
}

export interface Checks {
  /** name -> (argv, seconds) */
  readonly commands: Map<string, [string[], number]>;
  readonly auto_approve_change: boolean;
  readonly staging: Staging | null;
  readonly flows: Map<string, Flow>;
  readonly change_gate: ChangeGate;
}

/** `Checks(...)` of Python: what is not given is nothing declared. */
export function newChecks(init: Partial<Checks> = {}): Checks {
  return {
    commands: new Map(),
    auto_approve_change: false,
    staging: null,
    flows: new Map(),
    change_gate: new ChangeGate(),
    ...init,
  };
}

/** The repo's app did not come up. */
export class StagingError extends Error {
  override name = "StagingError";
}

/** One result of `run`: `ok` null = could not be run (not the change's fault). */
export interface CheckResult {
  name: string;
  ok: boolean | null;
  output: string;
  reused?: boolean;
}

/** `shlex.split(s)` (POSIX rules): spaces split, quotes and backslashes group. */
function shlexSplit(s: string): string[] {
  const out: string[] = [];
  let word: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (/\s/.test(c)) {
      if (word !== null) out.push(word);
      word = null;
    } else if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) throw new ValueError("No closing quotation");
      word = (word ?? "") + s.slice(i + 1, end);
      i = end;
    } else if (c === '"') {
      let part = "";
      for (i++; ; i++) {
        if (i >= s.length) throw new ValueError("No closing quotation");
        if (s[i] === '"') break;
        if (s[i] === "\\" && i + 1 < s.length && '"\\'.includes(s[i + 1])) i++;
        part += s[i];
      }
      word = (word ?? "") + part;
    } else if (c === "\\") {
      if (i + 1 >= s.length) throw new ValueError("No escaped character");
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
  else throw new ValueError(`run: a command string or a list, not ${JSON.stringify(runValue)}`);
  if (argv.length === 0) throw new ValueError("empty command");
  return argv;
}

/** Python `repr` of what a flow's list held: a string in single quotes, else as it is. */
function pyRepr(x: unknown): string {
  if (typeof x !== "string") return String(x);
  const quote = x.includes("'") && !x.includes('"') ? '"' : "'";
  return quote + x.replaceAll("\\", "\\\\").replaceAll(quote, `\\${quote}`) + quote;
}

/** Python `float(x)`: a number, a boolean or a string that reads as one. */
function toFloat(x: unknown): number {
  if (typeof x === "number") return x;
  if (typeof x === "boolean") return x ? 1 : 0;
  if (typeof x === "string") {
    const n = Number(x.replaceAll("_", ""));
    if (x.trim() === "" || Number.isNaN(n)) {
      throw new ValueError(`could not convert string to float: ${pyRepr(x)}`);
    }
    return n;
  }
  throw new ValueError(`float() argument must be a string or a real number, not ${typeof x}`);
}

type Dict = Record<string, unknown>;

function dict(x: unknown, what: string): Dict {
  if (typeof x !== "object" || x === null || Array.isArray(x)) {
    throw new ValueError(`${what} is not a table`);
  }
  return x as Dict;
}

function list(x: unknown, what: string): unknown[] {
  if (!Array.isArray(x)) throw new ValueError(`${what} is not a list`);
  return x;
}

function flow(name: string, d: Dict): Flow {
  const steps = list(d.steps ?? [...STEPS], `flow ${name}: steps`);
  const gates = list(d.gates ?? [...GATES], `flow ${name}: gates`);
  for (const [what, picked, known] of [
    ["step", steps, STEPS],
    ["gate", gates, GATES],
  ] as const) {
    const bad = picked.find((x) => !(known as readonly unknown[]).includes(x));
    if (bad !== undefined) {
      throw new ValueError(
        `flow ${name}: unknown ${what} ${pyRepr(bad)} (one of ${known.join(", ")})`,
      );
    }
  }
  if (!(steps.includes("plan") && steps.includes("code"))) {
    throw new ValueError(`flow ${name}: steps must keep plan and code`);
  }
  if (!gates.includes("done")) {
    throw new ValueError(`flow ${name}: gates must keep done, a human signs before a deploy`);
  }
  return new Flow(
    STEPS.filter((s) => steps.includes(s)),
    GATES.filter((g) => gates.includes(g)),
    String(d.about ?? ""),
  );
}

function changeGate(d: Dict): ChangeGate {
  const paths = d.paths ?? [];
  const most = d.max_files ?? null;
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string" && p !== "")) {
    throw new ValueError("change_gate.paths: a list of path patterns");
  }
  if (most !== null && !(typeof most === "number" && Number.isInteger(most) && most >= 1)) {
    throw new ValueError("change_gate.max_files: a whole number of files, 1 or more");
  }
  return new ChangeGate(paths, most);
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** What the repo declares; none when it has no file. A broken file raises ValueError. */
export function load(repo: string): Checks {
  const label = [FILE, OLD_FILE].find((f) => isFile(path.join(repo, f)));
  if (label === undefined) return newChecks();
  let d: Dict;
  const commands = new Map<string, [string[], number]>();
  const flows = new Map<string, Flow>();
  let staging: Staging | null = null;
  let gate: ChangeGate;
  try {
    d = parseToml(readFileSync(path.join(repo, label), "utf-8"));
    for (const [name, c] of Object.entries(dict(d.checks ?? {}, "checks"))) {
      const t = dict(c, `checks.${name}`);
      if (!Object.hasOwn(t, "run")) throw new ValueError("'run'");
      commands.set(name, [argvOf(t.run), toFloat(t.timeout ?? 300)]);
    }
    const s = dict(d.staging ?? {}, "staging");
    if (Object.keys(s).length > 0) {
      if (!Object.hasOwn(s, "run")) throw new ValueError("'run'");
      if (!Object.hasOwn(s, "url")) throw new ValueError("'url'");
      const env = Object.fromEntries(
        Object.entries(dict(s.env ?? {}, "staging.env")).map(([k, v]) => [k, String(v)]),
      );
      staging = { argv: argvOf(s.run), url: String(s.url), env, timeout: toFloat(s.timeout ?? 60) };
    }
    for (const [name, f] of Object.entries(dict(d.flows ?? {}, "flows"))) {
      flows.set(name, flow(name, dict(f, `flow ${name}`)));
    }
    gate = changeGate(dict(d.change_gate ?? {}, "change_gate"));
  } catch (e) {
    if (e instanceof ValueError) throw new ValueError(`${label}: ${e.message}`);
    throw e;
  }
  return {
    commands,
    auto_approve_change: d.auto_approve_change === true,
    staging,
    flows,
    change_gate: gate,
  };
}

/**
 * `name` as something to execute: a file in the repo (Windows: also .exe/.cmd/.bat),
 * else a program on PATH. A child's cwd does not move where Windows looks for it.
 */
function program(repo: string, name: string): string | null {
  if (name.includes("/") || name.includes("\\")) {
    for (const ext of ["", ".exe", ".cmd", ".bat"]) {
      const p = path.resolve(repo, name + ext);
      if (isFile(p)) return p;
    }
    return null;
  }
  return which(name);
}

/**
 * Start `prog`: resolves once the process exists, rejects (an OSError) when it cannot start.
 * It leads its own process group (not on Windows), for `stop`.
 */
export function launch(
  prog: string,
  args: string[],
  opts: { cwd: string; env?: NodeJS.ProcessEnv; stdio: StdioOptions },
): Promise<ChildProcess> {
  const options = {
    cwd: opts.cwd,
    env: opts.env,
    stdio: opts.stdio,
    windowsHide: true,
    detached: process.platform !== "win32",
  };
  // Node refuses to start a .cmd or .bat directly (Windows runs those through cmd.exe).
  // ponytail: quotes doubled for cmd.exe; arguments with % or ^ may still be read by it.
  const batch = process.platform === "win32" && /\.(cmd|bat)$/i.test(prog);
  const quoted = [prog, ...args].map((a) => `"${a.replaceAll('"', '""')}"`).join(" ");
  const child = batch
    ? spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${quoted}"`], {
        ...options,
        windowsVerbatimArguments: true,
      })
    : spawn(prog, args, options);
  const { promise, resolve, reject } = Promise.withResolvers<ChildProcess>();
  child.once("spawn", () => resolve(child));
  child.once("error", reject);
  return promise;
}

/** Where a child's stdout and stderr go, in the order it wrote them (a pipe a grandchild keeps open never ends). */
function sink(): { fd: number; read: () => string; dispose: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "luxebots-out-"));
  const file = path.join(dir, "out");
  const fd = openSync(file, "w+");
  let open = true;
  return {
    fd,
    read: () => readFileSync(file).toString("utf-8"),
    dispose: () => {
      if (open) closeSync(fd);
      open = false;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Resolves when `proc` has ended. */
function exited(proc: ChildProcess): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  if (proc.exitCode !== null || proc.signalCode !== null) resolve();
  else proc.once("exit", () => resolve());
  return promise;
}

/**
 * Every declared check, one after another (a failed one does not stop the next) ->
 * [{"name", "ok", "output"}]: `ok` null = could not be run (not the change's fault),
 * `output` = the end of what it printed. A check that passed on exactly these files (same
 * git fingerprint, within `REUSE_S`) is not run again: its result says so (`reused`).
 * A pass counts for reuse only when the files did not change while the checks ran.
 */
export async function run(
  repo: string,
  declared?: Checks,
  signal?: AbortSignal,
): Promise<CheckResult[]> {
  const before = await fingerprint(repo);
  const out: CheckResult[] = [];
  const ran: [string, string][] = [];
  for (const [name, [argv, limit]] of (declared ?? load(repo)).commands) {
    signal?.throwIfAborted();
    const key = JSON.stringify([path.resolve(repo), name, argv]);
    const hit = passed.get(key);
    const now = performance.now() / 1000;
    if (before && hit && hit[0] === before && now - hit[1] < REUSE_S) {
      const said = `${hit[2]}\n(not run again: it passed on these same files)`;
      out.push({ name, ok: true, output: said.slice(-OK_TAIL), reused: true });
      continue;
    }
    const prog = program(repo, argv[0]);
    const output = sink();
    try {
      let proc: ChildProcess;
      try {
        if (prog === null) throw new Error(`not found: ${argv[0]}`);
        proc = await launch(prog, argv.slice(1), {
          cwd: repo,
          stdio: ["ignore", output.fd, output.fd],
        });
      } catch (e) {
        out.push({ name, ok: null, output: `could not run: ${(e as Error).message}` });
        continue;
      }
      let ok: boolean;
      let said: string;
      try {
        await abortable(timeout(exited(proc), limit * 1000), signal);
        ok = proc.exitCode === 0;
        said = output.read().trim();
      } catch (e) {
        if (!isAbort(e) && (e as Error).name !== "TimeoutError") throw e;
        await stop(proc);
        if (isAbort(e)) throw e;
        ok = false;
        said = `timed out after ${limit}s`;
      }
      out.push({ name, ok, output: said.slice(-(ok ? OK_TAIL : TAIL)) });
      passed.delete(key);
      if (ok) ran.push([key, out[out.length - 1].output]);
    } finally {
      output.dispose();
    }
  }
  if (before && ran.length > 0 && (await fingerprint(repo)) === before) {
    for (const [key, said] of ran) passed.set(key, [before, performance.now() / 1000, said]);
  }
  return out;
}

/** `- tests: passed` / `- tests: FAILED` with its output indented, for a human or a model. */
export function text(results: CheckResult[]): string {
  const lines: string[] = [];
  for (const c of results) {
    lines.push(`- ${c.name}: ${c.ok === true ? "passed" : c.ok === false ? "FAILED" : "not run"}`);
    if (c.ok !== true && c.output !== "") {
      lines.push(...c.output.split(/\r\n|[\n\r\u0085\u2028\u2029]/).map((ln) => `  ${ln}`));
    }
  }
  return lines.join("\n");
}

/** Whether something answers at `url` (an error page is an answer), never through a proxy. */
export async function answers(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
    await res.body?.cancel();
  } catch {
    return false;
  }
  return true;
}

/** The whole process tree: the server is usually a child of the command (npm -> node). */
export async function stop(proc: ChildProcess): Promise<void> {
  const ended = exited(proc);
  if (proc.exitCode === null && proc.signalCode === null) {
    if (process.platform === "win32") {
      await promisify(execFile)("taskkill", ["/T", "/F", "/PID", String(proc.pid)], {
        windowsHide: true,
      }).catch(() => undefined);
    } else {
      try {
        process.kill(-(proc.pid as number), "SIGTERM");
      } catch {
        // the group is gone already
      }
    }
    proc.kill();
  }
  await ended;
}

/**
 * The repo's app, running for as long as `body` does: started with the declared
 * command, `body` entered once its url answers. Raises StagingError when it does not come up,
 * or when something else already answers there (QA would test the wrong app).
 * (Python's `async with serve(...)`: the block is the function `body`.)
 */
export async function serve<T>(repo: string, s: Staging, body: () => Promise<T>): Promise<T> {
  if (await answers(s.url))
    throw new StagingError(`something already answers at ${s.url}: stop it first`);
  const prog = program(repo, s.argv[0]);
  if (prog === null) throw new StagingError(`not found: ${s.argv[0]}`);
  const said = sink();
  try {
    let proc: ChildProcess;
    try {
      proc = await launch(prog, s.argv.slice(1), {
        cwd: repo,
        env: { ...process.env, ...s.env },
        stdio: ["ignore", said.fd, said.fd],
      });
    } catch (e) {
      throw new StagingError(`could not run: ${(e as Error).message}`);
    }
    try {
      const deadline = performance.now() / 1000 + s.timeout;
      while (!(await answers(s.url))) {
        const gone = proc.exitCode !== null || proc.signalCode !== null;
        if (gone || performance.now() / 1000 > deadline) {
          const tail = said.read().trim().slice(-OK_TAIL);
          const why = gone
            ? `exited with code ${proc.exitCode ?? proc.signalCode}`
            : `no answer at ${s.url} after ${s.timeout}s`;
          throw new StagingError(why + (tail !== "" ? `: ${tail}` : ""));
        }
        await sleep(300);
      }
      return await body();
    } finally {
      await stop(proc);
    }
  } finally {
    said.dispose();
  }
}
