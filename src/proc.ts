/**
 * Child processes: start one (a `.cmd` too, on Windows), wait for it with a time limit while
 * its output is gathered, and stop it with everything it started. Knows nothing of checks.
 */
import { type ChildProcess, execFile, type StdioOptions, spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { abortable, timeout } from "./aio.ts";

/**
 * Start `prog`: resolves once the process exists, rejects (an OSError) when it cannot start.
 * It leads its own process group (not on Windows), for `stop`.
 */
export function launch(
  prog: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; stdio: StdioOptions },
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
export function sink(): { fd: number; read: () => string; dispose: () => void } {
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

/** Resolves when `proc` has ended (at once if it already has). */
export function exited(proc: ChildProcess): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  if (proc.exitCode !== null || proc.signalCode !== null) resolve();
  else proc.once("exit", () => resolve());
  return promise;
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
 * Run `prog` to its end: its exit code (null: ended by a signal) and what it printed, stdout
 * and stderr together. Rejects (an OSError) when it cannot start, with a TimeoutError after
 * `ms`, or with an abort error when `signal` aborts; in the last two the whole tree is stopped first.
 */
export async function exec(
  prog: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; ms: number; signal?: AbortSignal },
): Promise<{ code: number | null; output: string }> {
  const out = sink();
  try {
    const proc = await launch(prog, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["ignore", out.fd, out.fd],
    });
    try {
      await abortable(timeout(exited(proc), opts.ms), opts.signal);
    } catch (e) {
      await stop(proc);
      throw e;
    }
    return { code: proc.exitCode, output: out.read() };
  } finally {
    out.dispose();
  }
}
