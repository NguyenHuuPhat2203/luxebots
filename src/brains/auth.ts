/**
 * Claude Code identity for the harness, isolated from the host user's ~/.claude.
 *
 * `CLAUDE_CONFIG_DIR` makes the Claude Code binary keep credentials, settings and session
 * transcripts under `configDir`; the host's own Claude Code login is never read or touched.
 * Exactly one of two credentials exists at a time:
 * - subscription: the official OAuth flow driven through the CLI; the harness never reads
 *   or forwards the token.
 * - Anthropic API key: kept in `<home>/anthropic_api_key` and passed as `ANTHROPIC_API_KEY`.
 * Switching to one removes the other (`claude auth logout` on the isolated dir, or deleting
 * the key file), and credential env vars the host may have set are blanked for the binary.
 */
import { type ChildProcess, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { PassThrough } from "node:stream";
import { timeout } from "../std/aio.ts";
import { ValueError } from "../std/compat.ts";
import { exec, exited } from "../std/proc.ts";

// biome-ignore lint/suspicious/noControlCharactersInRegex: stops at OSC-8 hyperlink escapes
const URL_RE = /https:\/\/[^\s\x1b\x07]+/;
export const KEY_ENV = "ANTHROPIC_API_KEY";
// Host env vars that could hand the binary a second credential: blanked (empty = unset).
const CREDENTIAL_ENV = [KEY_ENV, "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"];
/** A one-shot `claude` call (status, logout) that has not ended by then is stopped. */
const CLI_TIMEOUT_MS = 30_000;
/** `loggedIn` keeps its answer this long: every chat message asks, and each ask runs the binary. */
const LOGGED_IN_TTL_MS = 30_000;

/** One cheap authenticated call; never echoes the key. */
async function checkKey(key: string, fetchFn: typeof fetch): Promise<void> {
  const res = await fetchFn("https://api.anthropic.com/v1/models?limit=1", {
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
    signal: AbortSignal.timeout(15_000),
  });
  await res.body?.cancel();
  if (!res.ok) throw new ValueError(`Anthropic rejected the key (HTTP ${res.status})`);
}

/** A child's stdout and stderr as one stream, like Python's `stderr=STDOUT`. */
function merged(child: ChildProcess): PassThrough {
  const out = new PassThrough();
  let open = 2;
  for (const s of [child.stdout, child.stderr]) {
    s?.on("data", (d) => out.write(d));
    s?.on("end", () => {
      if (--open === 0) out.end();
    });
  }
  return out;
}

/** What `claude auth status --json` says: the fields read here, anything else it adds kept as is. */
interface AuthStatus {
  loggedIn?: boolean;
  email?: string;
  authMethod?: string;
  error?: string;
  [key: string]: unknown;
}

export class ClaudeAuth {
  readonly configDir: string;
  readonly keyFile: string;
  /**
   * Live: ClaudeBrain holds this same object, so switching method at runtime applies to the
   * next turn without a restart.
   */
  readonly env: Record<string, string>;
  private login: ChildProcess | null = null;
  private readonly cliTimeoutMs: number;
  private readonly bin: () => string;
  private readonly fetchFn: typeof fetch;
  private seen: { loggedIn: boolean; at: number } | null = null;
  private generation = 0; // bumped by every credential change

  /**
   * `bin` finds the CLI to run (a function, so a missing package throws only when it is used);
   * `cliTimeoutMs` stops one that hangs; `fetchFn` makes the one HTTP call (the key check).
   * Tests pass all three.
   */
  constructor(
    configDir: string,
    opts: { cliTimeoutMs?: number; bin?: () => string; fetchFn?: typeof fetch } = {},
  ) {
    this.configDir = configDir;
    this.cliTimeoutMs = opts.cliTimeoutMs ?? CLI_TIMEOUT_MS;
    this.bin = opts.bin ?? ClaudeAuth.bin;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.keyFile = path.join(path.dirname(configDir), "anthropic_api_key");
    this.env = { CLAUDE_CONFIG_DIR: configDir };
    for (const k of CREDENTIAL_ENV) this.env[k] = "";
    if (existsSync(this.keyFile) && statSync(this.keyFile).isFile()) {
      this.env[KEY_ENV] = readFileSync(this.keyFile, "utf-8").trim();
    }
  }

  /** Check the key, drop the subscription login, then use the key. */
  async setApiKey(key: string): Promise<void> {
    key = key.trim();
    if (!key.startsWith("sk-ant-")) {
      throw new ValueError("not an Anthropic API key (expected sk-ant-…)");
    }
    await checkKey(key, this.fetchFn);
    const out = await this.run("auth", "logout"); // the isolated dir only, never the host's
    if (out.code !== 0) {
      // the subscription is still there: do not keep both credentials
      throw new Error(
        `claude auth logout exited with code ${out.code}: ${out.output.trim().slice(0, 300)}`,
      );
    }
    mkdirSync(path.dirname(this.keyFile), { recursive: true });
    writeFileSync(this.keyFile, key, "utf-8");
    chmodSync(this.keyFile, 0o600); // owner-only on POSIX; Windows keeps the profile ACL
    this.env[KEY_ENV] = key;
    this.forgetLogin();
  }

  /** Delete the key (before a subscription login). Returns whether one was set. */
  dropApiKey(): boolean {
    rmSync(this.keyFile, { force: true });
    const had = Boolean(this.env[KEY_ENV]);
    this.env[KEY_ENV] = "";
    this.forgetLogin();
    return had;
  }

  usingApiKey(): boolean {
    return Boolean(this.env[KEY_ENV]);
  }

  async status(): Promise<AuthStatus> {
    const { output } = await this.run("auth", "status", "--json");
    try {
      return JSON.parse(output);
    } catch {
      return { loggedIn: false, error: output.trim().slice(0, 200) };
    }
  }

  /** Whether a login exists; the answer is kept for `LOGGED_IN_TTL_MS` unless the credentials change. */
  async loggedIn(): Promise<boolean> {
    if (this.seen && performance.now() - this.seen.at < LOGGED_IN_TTL_MS) return this.seen.loggedIn;
    const generation = this.generation;
    const loggedIn = Boolean((await this.status()).loggedIn);
    // a credential change while the cli ran made this answer stale: give it, do not keep it
    if (generation === this.generation) this.seen = { loggedIn, at: performance.now() };
    return loggedIn;
  }

  /** The credentials changed: the kept `loggedIn` answer, and any still being fetched, no longer holds. */
  private forgetLogin(): void {
    this.seen = null;
    this.generation++;
  }

  /**
   * Spawn `claude auth login`; returns the URL the human must open. The CLI then
   * waits on stdin for the code shown after consent (`submitCode`).
   */
  async startLogin(): Promise<string> {
    await this.cancelLogin();
    mkdirSync(this.configDir, { recursive: true });
    const child = spawn(this.bin(), ["auth", "login", "--claudeai"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...this.env },
      windowsHide: true,
    });
    this.login = child;
    const failed = new Promise<never>((_, reject) => child.once("error", reject));
    const it = merged(child)[Symbol.asyncIterator]();
    let buf = "";
    for (;;) {
      const next = await timeout(Promise.race([it.next(), failed]), 30_000);
      if (next.done) {
        throw new Error(`claude auth login exited: ${buf.trim().slice(0, 300)}`);
      }
      buf += Buffer.from(next.value).toString("utf-8");
      const m = URL_RE.exec(buf);
      if (m) return m[0];
    }
  }

  async submitCode(code: string): Promise<AuthStatus> {
    const child = this.login;
    if (!child?.stdin) throw new Error("no login in progress; run /login first");
    child.stdin.end(`${code.trim()}\n`);
    try {
      await timeout(exited(child), 60_000);
    } finally {
      this.login = null;
      this.forgetLogin();
    }
    return await this.status();
  }

  async cancelLogin(): Promise<void> {
    const child = this.login;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill();
      await exited(child);
    }
    this.login = null;
  }

  /** Sign out of whichever method is in use. */
  async logout(): Promise<string> {
    if (this.dropApiKey()) return "API key removed";
    const { output } = await this.run("auth", "logout");
    this.forgetLogin();
    return output.trim() || "logged out";
  }

  /** `claude <args>` to its end: its exit code and its output. Stopped after `cliTimeoutMs`. */
  private run(...args: string[]): Promise<{ code: number | null; output: string }> {
    return exec(this.bin(), args, {
      env: { ...process.env, ...this.env },
      ms: this.cliTimeoutMs,
    });
  }

  /**
   * The Claude Code binary bundled with the SDK (the platform package the SDK itself resolves),
   * not whatever `claude` is on PATH.
   */
  private static bin(): string {
    const ext = process.platform === "win32" ? ".exe" : "";
    const pkg = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
    try {
      return createRequire(import.meta.url).resolve(`${pkg}/claude${ext}`);
    } catch {
      throw new Error(
        `Claude Code binary not found (${pkg}): reinstall @anthropic-ai/claude-agent-sdk without --omit=optional`,
      );
    }
  }
}
