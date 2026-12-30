import type { ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { Secrets } from "../core/secrets.ts";
import { errorText } from "../std/compat.ts";
import { openConsole, runToEnd, stopProcessTree, whenExited } from "../std/proc.ts";
import { ClaudeCli } from "./claude_cli.ts";

const LOGIN_ARGUMENTS: readonly string[] = ["auth", "login", "--claudeai"];
export const KEY_ENV: string = "ANTHROPIC_API_KEY";
const API_KEY_SECRET = "anthropic.api_key";
const CREDENTIAL_ENV: readonly string[] = [
  KEY_ENV,
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
];
const CLI_TIMEOUT_MS = 30_000;
const LOGGED_IN_TTL_MS = 30_000;
const LOGOUT_ERROR_CHARS = 300;
const STATUS_ERROR_CHARS = 200;

interface AuthStatus {
  loggedIn?: boolean;
  email?: string;
  authMethod?: string;
  error?: string;
  [key: string]: unknown;
}

interface ClaudeAuthOptions {
  cliTimeoutMs?: number;
  cli?: ClaudeCli;
  fetchFn?: typeof fetch;
  openWindow?: typeof openConsole;
  secrets?: Secrets;
  env?: Record<string, string>;
  now?: () => number;
}

interface LoginCache {
  readonly isLoggedIn: boolean;
  readonly email: string;
  readonly checkedAt: number;
}

function keepStaleAnswer(): void {}

function statusFrom(output: string): AuthStatus {
  const unreadable: AuthStatus = {
    loggedIn: false,
    error: output.trim().slice(0, STATUS_ERROR_CHARS),
  };
  try {
    const parsed: unknown = JSON.parse(output);
    return typeof parsed === "object" && parsed !== null ? { ...parsed } : unreadable;
  } catch {
    return unreadable;
  }
}

export class ClaudeAuth {
  readonly configDir: string;
  readonly cli: ClaudeCli;
  private readonly env: Record<string, string>;
  private window: ChildProcess | null = null;
  private readonly openWindow: typeof openConsole;
  private readonly cliTimeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  protected readonly secrets: Secrets;
  private isSettingKey: boolean = false;
  private loginCache: LoginCache | null = null;
  private pendingLogin: Promise<boolean> | null = null;
  private credentialGeneration: number = 0;

  constructor(configDir: string, options: ClaudeAuthOptions = {}) {
    this.configDir = configDir;
    this.cliTimeoutMs = options.cliTimeoutMs ?? CLI_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
    this.openWindow = options.openWindow ?? openConsole;
    this.now = options.now ?? ((): number => performance.now());
    this.secrets = options.secrets ?? Secrets.inHome(path.dirname(configDir));
    this.env = { ...options.env, CLAUDE_CONFIG_DIR: configDir, DISABLE_AUTOUPDATER: "1" };
    for (const name of CREDENTIAL_ENV) this.env[name] = "";
    this.cli = options.cli ?? new ClaudeCli({ env: (): Record<string, string> => this.env });
    this.secrets.onChange(API_KEY_SECRET, (_name, key): void => this.follow(key));
  }

  runEnv(): Record<string, string> {
    return { ...this.env, [KEY_ENV]: this.secrets.get(API_KEY_SECRET) ?? "" };
  }

  private follow(key: string | null): void {
    this.forgetLogin();
    if (key !== null && !this.isSettingKey) void this.run("auth", "logout").catch((): void => {});
  }

  async setApiKey(key: string): Promise<void> {
    const trimmed: string = key.trim();
    await this.secrets.validate(API_KEY_SECRET, trimmed, this.fetchFn);
    const { exitCode, output } = await this.run("auth", "logout");
    if (exitCode !== 0) {
      throw new Error(
        `claude auth logout exited with code ${exitCode}: ${output.trim().slice(0, LOGOUT_ERROR_CHARS)}`,
      );
    }
    this.isSettingKey = true;
    try {
      this.secrets.set(API_KEY_SECRET, trimmed, { verified: true });
    } finally {
      this.isSettingKey = false;
    }
  }

  dropApiKey(): boolean {
    const wasSet: boolean = this.secrets.drop(API_KEY_SECRET);
    this.forgetLogin();
    return wasSet;
  }

  usingApiKey(): boolean {
    return this.secrets.has(API_KEY_SECRET);
  }

  async status(): Promise<AuthStatus> {
    try {
      this.cli.programPath();
    } catch (error) {
      return { loggedIn: false, error: errorText(error) };
    }
    const { output } = await this.run("auth", "status", "--json");
    return statusFrom(output);
  }

  async loggedIn(): Promise<boolean> {
    const cached: LoginCache | null = this.loginCache;
    if (cached === null) return await this.checkLogin();
    if (this.now() - cached.checkedAt >= LOGGED_IN_TTL_MS) {
      void this.checkLogin().catch(keepStaleAnswer);
    }
    return cached.isLoggedIn;
  }

  email(): string {
    return this.loginCache?.email ?? "";
  }

  private checkLogin(): Promise<boolean> {
    if (this.pendingLogin !== null) return this.pendingLogin;
    const check: Promise<boolean> = this.askLogin();
    const settled = (): void => {
      if (this.pendingLogin === check) this.pendingLogin = null;
    };
    this.pendingLogin = check;
    void check.then(settled, settled);
    return check;
  }

  private async askLogin(): Promise<boolean> {
    const generation: number = this.credentialGeneration;
    const { loggedIn, email } = await this.status();
    const isLoggedIn: boolean = Boolean(loggedIn);
    if (generation === this.credentialGeneration) {
      this.loginCache = {
        isLoggedIn,
        email: typeof email === "string" ? email : "",
        checkedAt: this.now(),
      };
    }
    return isLoggedIn;
  }

  private forgetLogin(): void {
    this.loginCache = null;
    this.pendingLogin = null;
    this.credentialGeneration++;
  }

  async signIn(): Promise<AuthStatus> {
    const bin: string = this.cli.programPath();
    if (this.window) await stopProcessTree(this.window);
    mkdirSync(this.configDir, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...process.env, ...this.runEnv() };
    const child: ChildProcess = await this.openWindow(bin, [...LOGIN_ARGUMENTS], {
      title: "Sign in to Claude Code",
      env,
    });
    this.window = child;
    await whenExited(child);
    if (this.window === child) this.window = null;
    this.forgetLogin();
    return await this.status();
  }

  signInLine(): string {
    const bin: string = this.cli.programPath();
    const login: string = LOGIN_ARGUMENTS.join(" ");
    return process.platform === "win32"
      ? `$env:CLAUDE_CONFIG_DIR = '${this.configDir}'; & '${bin}' ${login}`
      : `CLAUDE_CONFIG_DIR='${this.configDir}' '${bin}' ${login}`;
  }

  async logout(): Promise<string> {
    if (this.dropApiKey()) return "API key removed";
    const { output } = await this.run("auth", "logout");
    this.forgetLogin();
    return output.trim() || "logged out";
  }

  private async run(...args: string[]): Promise<{ exitCode: number | null; output: string }> {
    return await runToEnd(this.cli.programPath(), args, {
      env: { ...process.env, ...this.runEnv() },
      timeoutMs: this.cliTimeoutMs,
    });
  }
}
