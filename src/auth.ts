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
import { timeout } from "./aio.ts";
import { ValueError } from "./compat.ts";

// biome-ignore lint/suspicious/noControlCharactersInRegex: stops at OSC-8 hyperlink escapes
const URL_RE = /https:\/\/[^\s\x1b\x07]+/;
export const KEY_ENV = "ANTHROPIC_API_KEY";
// Host env vars that could hand the binary a second credential: blanked (empty = unset).
const CREDENTIAL_ENV = [KEY_ENV, "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"];

/** One cheap authenticated call; never echoes the key. */
async function checkKey(key: string): Promise<void> {
  const res = await fetch("https://api.anthropic.com/v1/models?limit=1", {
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

/** Resolves when `child` has exited (at once if it already has). */
function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once("close", () => resolve()));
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

  constructor(configDir: string) {
    this.configDir = configDir;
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
    await checkKey(key);
    await this.run("auth", "logout"); // the isolated dir only, never the host's
    mkdirSync(path.dirname(this.keyFile), { recursive: true });
    writeFileSync(this.keyFile, key, "utf-8");
    chmodSync(this.keyFile, 0o600); // owner-only on POSIX; Windows keeps the profile ACL
    this.env[KEY_ENV] = key;
  }

  /** Delete the key (before a subscription login). Returns whether one was set. */
  dropApiKey(): boolean {
    rmSync(this.keyFile, { force: true });
    const had = Boolean(this.env[KEY_ENV]);
    this.env[KEY_ENV] = "";
    return had;
  }

  // biome-ignore lint/suspicious/noExplicitAny: JSON from `auth status --json`, read by key
  async status(): Promise<Record<string, any>> {
    const out = await this.run("auth", "status", "--json");
    try {
      return JSON.parse(out);
    } catch {
      return { loggedIn: false, error: out.trim().slice(0, 200) };
    }
  }

  async loggedIn(): Promise<boolean> {
    return Boolean((await this.status()).loggedIn);
  }

  /**
   * Spawn `claude auth login`; returns the URL the human must open. The CLI then
   * waits on stdin for the code shown after consent (`submitCode`).
   */
  async startLogin(): Promise<string> {
    await this.cancelLogin();
    mkdirSync(this.configDir, { recursive: true });
    const child = spawn(ClaudeAuth.bin(), ["auth", "login", "--claudeai"], {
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

  // biome-ignore lint/suspicious/noExplicitAny: see `status`
  async submitCode(code: string): Promise<Record<string, any>> {
    const child = this.login;
    if (!child?.stdin) throw new Error("no login in progress; run /login first");
    child.stdin.end(`${code.trim()}\n`);
    try {
      await timeout(exited(child), 60_000);
    } finally {
      this.login = null;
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
    return (await this.run("auth", "logout")).trim() || "logged out";
  }

  private async run(...args: string[]): Promise<string> {
    const child = spawn(ClaudeAuth.bin(), args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...this.env },
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    const out = merged(child);
    out.on("data", (d: Buffer) => chunks.push(d));
    const done = new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      out.once("end", resolve);
    });
    try {
      await timeout(done, 30_000);
    } catch (e) {
      child.kill(); // Python leaves it running; an orphan `claude` is worse
      throw e;
    }
    return Buffer.concat(chunks).toString("utf-8");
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
