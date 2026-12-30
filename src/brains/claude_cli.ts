/**
 * The Claude Code installed on this machine: where it is, which version it is, and whether it
 * can serve luxebots. luxebots brings no copy of its own and installs none; it runs the owner's,
 * with a sign-in of its own (`ClaudeAuth`). The one thing it may change is that install's
 * version, through Claude Code's own `claude update`, and only when a human asks (`update`).
 */
import { statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { hourly, older, versionIn } from "../core/release.ts";
import type { ClaudeCodeView } from "../core/wire.ts";
import { isFile, which } from "../std/compat.ts";
import { runToEnd } from "../std/proc.ts";

/** The oldest Claude Code luxebots runs: the one its Agent SDK was released with. Raise it with the SDK. */
export const MIN_CLAUDE = "2.1.330";
/** Names the `claude` to run when it is not where `findClaude` looks. */
const CLAUDE_PATH_ENV = "LUXEBOTS_CLAUDE";
const SETUP = "https://code.claude.com/docs/en/setup";
/**
 * What the suggestion compares with. The `stable` channel is about a week behind `latest`: an
 * install that updates itself is ahead of it, so only one that fell behind is told.
 */
const STABLE = "https://downloads.claude.ai/claude-code-releases/stable";
const VERSION_MS = 30_000;
/** An update downloads some hundred megabytes. */
const UPDATE_MS = 15 * 60_000;

/** Why Claude Code cannot serve a run, and what the human does about it. */
export interface ClaudeProblem {
  reason: "not_installed" | "too_old";
  text: string;
}

/**
 * The machine's `claude`: what `LUXEBOTS_CLAUDE` names, else the one on PATH, else the one the
 * native installer puts in `~/.local/bin` (a PATH may be older than the install). Null: none.
 */
export function findClaude(userHome: string = homedir()): string | null {
  const own = process.env[CLAUDE_PATH_ENV];
  if (own) return isFile(own) ? own : null;
  const found = which("claude") ?? which(path.join(userHome, ".local", "bin", "claude"));
  if (found === null || !/\.(cmd|bat)$/i.test(found)) return found;
  // npm's shim on Windows, which the SDK cannot start: the program it runs is beside it
  const pkg = path.join("node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
  const exe = path.join(path.dirname(found), pkg);
  return isFile(exe) ? exe : null;
}

export class ClaudeCli {
  private readonly find: () => string | null;
  private readonly env: () => Record<string, string>;
  private readonly run: typeof runToEnd;
  private readonly stable: () => string | null;
  /** the version read last, and of which file (an update changes the file) */
  private read: { of: string; version: Promise<string | null> } | null = null;
  private updating = false;

  /**
   * `env`: what a `claude` that is only asked its version gets on top of ours (`ClaudeAuth`'s own
   * config folder, so the owner's is left alone). `find`, `run` and `fetchFn` are a test's.
   */
  constructor(
    opts: {
      env?: () => Record<string, string>;
      find?: () => string | null;
      run?: typeof runToEnd;
      fetchFn?: typeof fetch;
    } = {},
  ) {
    this.env = opts.env ?? (() => ({}));
    this.find = opts.find ?? findClaude;
    this.run = opts.run ?? runToEnd;
    this.stable = hourly(STABLE, opts.fetchFn);
  }

  /** The program to run, looked for at each use: one installed meanwhile is found without a restart. */
  bin(): string {
    const found = this.find();
    if (found === null) throw new Error(missing());
    return found;
  }

  /** Its version; null when it is not here or does not say one. */
  async version(): Promise<string | null> {
    const bin = this.find();
    if (bin === null) return null;
    const { mtimeMs, size } = statSync(bin);
    const of = `${bin}|${mtimeMs}|${size}`;
    if (this.read?.of !== of) this.read = { of, version: this.ask(bin) };
    const version = await this.read.version;
    if (version === null) this.read = null; // it may answer the next time
    return version;
  }

  private async ask(bin: string): Promise<string | null> {
    try {
      const env = { ...process.env, ...this.env() };
      const { code, output } = await this.run(bin, ["--version"], { env, ms: VERSION_MS });
      return code === 0 ? versionIn(output) : null;
    } catch {
      return null; // it does not start: the run that needs it says why
    }
  }

  /** Why no run can be served now; null: one can. A version it does not say is not held against it. */
  async problem(): Promise<ClaudeProblem | null> {
    if (this.find() === null) return { reason: "not_installed", text: missing() };
    const version = await this.version();
    if (version === null || !older(version, MIN_CLAUDE)) return null;
    return {
      reason: "too_old",
      text: `Claude Code ${version} is too old for this luxebots, which needs ${MIN_CLAUDE} or later: type /update`,
    };
  }

  /** What the page shows of it; it never waits for the network. */
  async view(): Promise<ClaudeCodeView> {
    const version = await this.version();
    const stable = this.stable();
    return {
      path: this.find() ?? "",
      version,
      problem: (await this.problem())?.text ?? null,
      newer: version !== null && stable !== null && older(version, stable) ? stable : null,
    };
  }

  /**
   * Run Claude Code's own `claude update` on the owner's install, and say what it did. It gets
   * the owner's environment, not luxebots': which channel it follows is the owner's setting.
   */
  async update(): Promise<string> {
    const bin = this.bin();
    if (this.updating) throw new Error("Claude Code is being updated already");
    this.updating = true;
    try {
      const before = await this.version();
      const { CLAUDECODE: _nested, ...env } = process.env;
      const { code, output } = await this.run(bin, ["update"], { env, ms: UPDATE_MS });
      const said = output.trim().slice(-500);
      if (code !== 0) throw new Error(`claude update exited with code ${code}: ${said}`);
      const after = await this.version();
      return before === after ? said : `Claude Code updated: ${before ?? "?"} → ${after ?? "?"}`;
    } finally {
      this.updating = false;
    }
  }
}

function missing(): string {
  const own = process.env[CLAUDE_PATH_ENV];
  return own
    ? `Claude Code was not found: ${CLAUDE_PATH_ENV} names ${own}, which is no file`
    : `Claude Code is not installed on this machine: install it (${SETUP}) and try again, or name it with ${CLAUDE_PATH_ENV}`;
}
