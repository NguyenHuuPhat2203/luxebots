import { statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { hourlyLookup, isOlderVersion, versionIn } from "../core/release.ts";
import type { ClaudeCodeView } from "../core/wire.ts";
import { isFile, which } from "../std/compat.ts";
import { runToEnd } from "../std/proc.ts";

export const MIN_CLAUDE: string = "2.1.330";
const CLAUDE_PATH_ENV = "LUXEBOTS_CLAUDE";
const SETUP_URL = "https://code.claude.com/docs/en/setup";
const STABLE_RELEASE_URL = "https://downloads.claude.ai/claude-code-releases/stable";
const VERSION_TIMEOUT_MS = 30_000;
const UPDATE_TIMEOUT_MS = 15 * 60_000;
const UPDATE_OUTPUT_TAIL_CHARS = 500;

export interface ClaudeProblem {
  reason: "not_installed" | "too_old";
  text: string;
}

export function hostEnv(): NodeJS.ProcessEnv {
  const { CLAUDECODE: _nestedSession, ...env } = process.env;
  return env;
}

export function findClaude(userHome: string = homedir()): string | null {
  const configured: string | undefined = process.env[CLAUDE_PATH_ENV];
  if (configured) return isFile(configured) ? configured : null;
  const found: string | null =
    which("claude") ?? which(path.join(userHome, ".local", "bin", "claude"));
  if (found === null || !/\.(cmd|bat)$/i.test(found)) return found;
  return programBehindNpmShim(found);
}

function programBehindNpmShim(shim: string): string | null {
  const packaged: string = path.join(
    "node_modules",
    "@anthropic-ai",
    "claude-code",
    "bin",
    "claude.exe",
  );
  const program: string = path.join(path.dirname(shim), packaged);
  return isFile(program) ? program : null;
}

interface ClaudeCliOptions {
  env?: () => Record<string, string>;
  find?: () => string | null;
  run?: typeof runToEnd;
  fetchFn?: typeof fetch;
}

interface FoundProgram {
  readonly program: string;
  readonly searchedWith: string;
}

interface AskedVersion {
  readonly fileKey: string;
  readonly version: Promise<string | null>;
}

export class ClaudeCli {
  private readonly find: () => string | null;
  private readonly env: () => Record<string, string>;
  private readonly run: typeof runToEnd;
  private readonly stable: () => string | null;
  private found: FoundProgram | null = null;
  private lastVersion: AskedVersion | null = null;
  private isUpdating: boolean = false;

  constructor(options: ClaudeCliOptions = {}) {
    this.env = options.env ?? ((): Record<string, string> => ({}));
    this.find = options.find ?? findClaude;
    this.run = options.run ?? runToEnd;
    this.stable = hourlyLookup(STABLE_RELEASE_URL, options.fetchFn);
  }

  programPath(): string {
    const program: string | null = this.locate();
    if (program === null) throw new Error(missingMessage());
    return program;
  }

  async version(): Promise<string | null> {
    const program: string | null = this.locate();
    return program === null ? null : await this.versionOf(program);
  }

  async problem(): Promise<ClaudeProblem | null> {
    const program: string | null = this.locate();
    if (program === null) return { reason: "not_installed", text: missingMessage() };
    return tooOld(await this.versionOf(program));
  }

  async view(): Promise<ClaudeCodeView> {
    const program: string | null = this.locate();
    const version: string | null = program === null ? null : await this.versionOf(program);
    const problem: ClaudeProblem | null =
      program === null ? { reason: "not_installed", text: missingMessage() } : tooOld(version);
    const stable: string | null = this.stable();
    return {
      path: program ?? "",
      version,
      problem: problem?.text ?? null,
      newer: version !== null && stable !== null && isOlderVersion(version, stable) ? stable : null,
    };
  }

  async update(): Promise<string> {
    const program: string = this.programPath();
    if (this.isUpdating) throw new Error("Claude Code is being updated already");
    this.isUpdating = true;
    try {
      const before: string | null = await this.version();
      const { exitCode, output } = await this.run(program, ["update"], {
        env: hostEnv(),
        timeoutMs: UPDATE_TIMEOUT_MS,
      });
      const said: string = output.trim().slice(-UPDATE_OUTPUT_TAIL_CHARS);
      if (exitCode !== 0) throw new Error(`claude update exited with code ${exitCode}: ${said}`);
      const after: string | null = await this.version();
      return before === after ? said : `Claude Code updated: ${before ?? "?"} → ${after ?? "?"}`;
    } finally {
      this.isUpdating = false;
    }
  }

  private locate(): string | null {
    const searchedWith: string = `${process.env[CLAUDE_PATH_ENV] ?? ""}\n${process.env.PATH ?? ""}`;
    if (this.found?.searchedWith === searchedWith && isFile(this.found.program)) {
      return this.found.program;
    }
    const program: string | null = this.find();
    this.found = program === null ? null : { program, searchedWith };
    return program;
  }

  private async versionOf(program: string): Promise<string | null> {
    const { mtimeMs, size } = statSync(program);
    const fileKey: string = `${program}|${mtimeMs}|${size}`;
    if (this.lastVersion?.fileKey !== fileKey) {
      this.lastVersion = { fileKey, version: this.askVersion(program) };
    }
    const version: string | null = await this.lastVersion.version;
    if (version === null) this.lastVersion = null;
    return version;
  }

  private async askVersion(program: string): Promise<string | null> {
    try {
      const env: NodeJS.ProcessEnv = { ...process.env, ...this.env() };
      const { exitCode, output } = await this.run(program, ["--version"], {
        env,
        timeoutMs: VERSION_TIMEOUT_MS,
      });
      return exitCode === 0 ? versionIn(output) : null;
    } catch {
      return null;
    }
  }
}

function tooOld(version: string | null): ClaudeProblem | null {
  if (version === null || !isOlderVersion(version, MIN_CLAUDE)) return null;
  return {
    reason: "too_old",
    text: `Claude Code ${version} is too old for this luxebots, which needs ${MIN_CLAUDE} or later: type /update`,
  };
}

function missingMessage(): string {
  const configured: string | undefined = process.env[CLAUDE_PATH_ENV];
  return configured
    ? `Claude Code was not found: ${CLAUDE_PATH_ENV} names ${configured}, which is no file`
    : `Claude Code is not installed on this machine: install it (${SETUP_URL}) and try again, or name it with ${CLAUDE_PATH_ENV}`;
}
