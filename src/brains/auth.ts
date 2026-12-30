/**
 * Claude Code identity for the harness, isolated from the host user's ~/.claude.
 *
 * The program is the Claude Code installed on this machine (`ClaudeCli`); the sign-in is our own:
 * `CLAUDE_CONFIG_DIR` makes it keep credentials, settings and session transcripts under
 * `configDir`, so the host's own Claude Code login is never read or touched.
 * Exactly one of two credentials exists at a time:
 * - subscription: the human signs in to Claude Code itself, in its own window (`signIn`);
 *   the harness sees neither the code nor the token.
 * - Anthropic API key: kept as `anthropic.api_key` in the home's `Secrets` and passed as
 *   `ANTHROPIC_API_KEY`; the env follows the store whoever changes it (this process, or
 *   `luxebots secret` once the server's clock has looked).
 * Switching to one removes the other (`claude auth logout` on the isolated dir, or dropping
 * the key), and credential env vars the host may have set are blanked for the binary.
 */
import type { ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { Secrets } from "../core/secrets.ts";
import { errorText } from "../std/compat.ts";
import { openConsole, runToEnd, stopProcessTree, whenExited } from "../std/proc.ts";
import { ClaudeCli } from "./claude_cli.ts";

/** What `claude` is asked for a sign-in with a plan. */
const LOGIN = ["auth", "login", "--claudeai"];
export const KEY_ENV = "ANTHROPIC_API_KEY";
/** The store's name for the API key. */
const KEY_NAME = "anthropic.api_key";
// Host env vars that could hand the binary a second credential: blanked (empty = unset).
const CREDENTIAL_ENV = [KEY_ENV, "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"];
/** A one-shot `claude` call (status, logout) that has not ended by then is stopped. */
const CLI_TIMEOUT_MS = 30_000;
/** `loggedIn` keeps its answer this long: every chat message asks, and each ask runs the binary. */
const LOGGED_IN_TTL_MS = 30_000;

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
  /** the machine's Claude Code, which every sign-in and every run goes through */
  readonly cli: ClaudeCli;
  /**
   * What every `claude` process gets whatever the login: the config dir, the host's credentials
   * blanked, and no update of itself behind the owner's back. The API key is not here: `runEnv`
   * reads it from the store at each use, so switching method at runtime applies to the next turn
   * without a restart and no field holds the key.
   */
  private readonly env: Record<string, string>;
  /** the sign-in window that is open */
  private window: ChildProcess | null = null;
  private readonly openWindow: typeof openConsole;
  private readonly cliTimeoutMs: number;
  private readonly fetchFn: typeof fetch;
  protected readonly secrets: Secrets;
  /** `setApiKey` is writing the key: it has signed the subscription out itself */
  private writing = false;
  private seen: { loggedIn: boolean; email: string; at: number } | null = null;
  private generation = 0; // bumped by every credential change

  /**
   * `cli` is the Claude Code to run (default: the machine's); `cliTimeoutMs` stops one that hangs;
   * `fetchFn` makes the one HTTP call (the key check); `openWindow` opens the sign-in's window.
   * `secrets`: the home's store (default: the one beside `configDir`). Tests pass all of them.
   */
  constructor(
    configDir: string,
    opts: {
      cliTimeoutMs?: number;
      cli?: ClaudeCli;
      fetchFn?: typeof fetch;
      openWindow?: typeof openConsole;
      secrets?: Secrets;
      /** more for every `claude` process (a test points it at a fake CLI) */
      env?: Record<string, string>;
    } = {},
  ) {
    this.configDir = configDir;
    this.cliTimeoutMs = opts.cliTimeoutMs ?? CLI_TIMEOUT_MS;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.openWindow = opts.openWindow ?? openConsole;
    this.secrets = opts.secrets ?? Secrets.in(path.dirname(configDir));
    this.env = { ...opts.env, CLAUDE_CONFIG_DIR: configDir, DISABLE_AUTOUPDATER: "1" };
    for (const k of CREDENTIAL_ENV) this.env[k] = "";
    this.cli = opts.cli ?? new ClaudeCli({ env: () => this.env });
    this.secrets.on(KEY_NAME, (_name, key) => this.follow(key));
  }

  /** The environment of a `claude` process: `env`, and the kept API key when there is one (read now). */
  runEnv(): Record<string, string> {
    return { ...this.env, [KEY_ENV]: this.secrets.get(KEY_NAME) ?? "" };
  }

  /**
   * The key in the store changed (set or dropped here, or by `luxebots secret`): the next turn
   * uses it. A key that someone else set puts the subscription away too, since the two are never
   * both in use (best effort: the key wins in the binary's env whatever this says).
   */
  private follow(key: string | null): void {
    this.forgetLogin();
    if (key !== null && !this.writing) void this.run("auth", "logout").catch(() => {});
  }

  /** Check the key, drop the subscription login, then use the key. */
  async setApiKey(key: string): Promise<void> {
    key = key.trim();
    await this.secrets.validate(KEY_NAME, key, this.fetchFn);
    const out = await this.run("auth", "logout"); // the isolated dir only, never the host's
    if (out.code !== 0) {
      // the subscription is still there: do not keep both credentials
      throw new Error(
        `claude auth logout exited with code ${out.code}: ${out.output.trim().slice(0, 300)}`,
      );
    }
    this.writing = true;
    try {
      this.secrets.set(KEY_NAME, key, { verified: true });
    } finally {
      this.writing = false;
    }
  }

  /** Drop the key (before a subscription login). Returns whether one was set. */
  dropApiKey(): boolean {
    const had = this.secrets.drop(KEY_NAME);
    this.forgetLogin(); // also when there was no key: the caller is about to look at the subscription
    return had;
  }

  usingApiKey(): boolean {
    return this.secrets.has(KEY_NAME);
  }

  async status(): Promise<AuthStatus> {
    try {
      this.cli.bin();
    } catch (e) {
      return { loggedIn: false, error: errorText(e) }; // no Claude Code here: nobody is signed in to it
    }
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
    const { loggedIn: signed, email } = await this.status();
    const loggedIn = Boolean(signed);
    // a credential change while the cli ran made this answer stale: give it, do not keep it
    if (generation === this.generation)
      this.seen = {
        loggedIn,
        email: typeof email === "string" ? email : "",
        at: performance.now(),
      };
    return loggedIn;
  }

  /** The address of the signed-in subscription as the last `loggedIn` found it; "" when it found none. */
  email(): string {
    return this.seen?.email ?? "";
  }

  /** The credentials changed: the kept `loggedIn` answer, and any still being fetched, no longer holds. */
  private forgetLogin(): void {
    this.seen = null;
    this.generation++;
  }

  /**
   * Claude Code's own sign-in, in a window of its own: the human signs in to it there, and nothing of that sign-in passes
   * through luxebots. Resolves with who is signed in once the window is closed; a second call closes the first one's.
   */
  async signIn(): Promise<AuthStatus> {
    const bin = this.cli.bin();
    if (this.window) await stopProcessTree(this.window);
    mkdirSync(this.configDir, { recursive: true });
    const env = { ...process.env, ...this.runEnv() };
    const child = await this.openWindow(bin, LOGIN, { title: "Sign in to Claude Code", env });
    this.window = child;
    await whenExited(child);
    if (this.window === child) this.window = null;
    this.forgetLogin();
    return await this.status();
  }

  /** The same sign-in as a line to type in a terminal, where luxebots cannot open a window for its human. */
  signInLine(): string {
    const bin = this.cli.bin();
    return process.platform === "win32"
      ? `$env:CLAUDE_CONFIG_DIR = '${this.configDir}'; & '${bin}' ${LOGIN.join(" ")}`
      : `CLAUDE_CONFIG_DIR='${this.configDir}' '${bin}' ${LOGIN.join(" ")}`;
  }

  /** Sign out of whichever method is in use. */
  async logout(): Promise<string> {
    if (this.dropApiKey()) return "API key removed";
    const { output } = await this.run("auth", "logout");
    this.forgetLogin();
    return output.trim() || "logged out";
  }

  /**
   * `claude <args>` to its end: its exit code and its output. Stopped after `cliTimeoutMs`.
   * Async, so a missing program rejects like any failed run (`follow` catches it) instead of throwing.
   */
  private async run(...args: string[]): Promise<{ code: number | null; output: string }> {
    return await runToEnd(this.cli.bin(), args, {
      env: { ...process.env, ...this.runEnv() },
      ms: this.cliTimeoutMs,
    });
  }
}
