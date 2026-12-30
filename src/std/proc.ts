/**
 * Child processes: start one (a `.cmd` too, on Windows), wait for it with a time limit while
 * its output is gathered, and stop it with everything it started. Knows nothing of checks.
 */
import { type ChildProcess, execFile, type StdioOptions, spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";
import { untilAborted, withTimeout } from "./aio.ts";
import { OperatingSystemError } from "./compat.ts";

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

/**
 * Where a child's stdout and stderr go, in the order it wrote them (a pipe a grandchild keeps open never ends).
 * `read` is all of it; `fresh` only what came since the last `fresh` (a character cut by the read waits for its rest).
 */
export function outputFile(): {
  fd: number;
  read: () => string;
  fresh: () => string;
  dispose: () => void;
} {
  const dir = mkdtempSync(path.join(tmpdir(), "luxebots-out-"));
  const file = path.join(dir, "out");
  const fd = openSync(file, "w+");
  let reader: number | null = null; // its own handle: reading must not move the child's file position
  let at = 0;
  const decoder = new StringDecoder("utf8");
  let open = true;
  return {
    fd,
    read: () => readFileSync(file).toString("utf-8"),
    fresh: () => {
      reader ??= openSync(file, "r");
      const buf = Buffer.alloc(65536);
      let text = "";
      for (let n = readSync(reader, buf, 0, buf.length, at); n > 0; ) {
        at += n;
        text += decoder.write(buf.subarray(0, n));
        n = readSync(reader, buf, 0, buf.length, at);
      }
      return text;
    },
    dispose: () => {
      if (open) closeSync(fd);
      if (reader !== null) closeSync(reader);
      open = false;
      reader = null;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Start `prog` in a console window of its own, for the human to use (Windows). It resolves with the window's process, which
 * ends when `prog` does; after a failure the window stays until a key is pressed, so what went wrong can be read.
 * ponytail: cmd.exe reads the line twice, so a path with `&` or `%` in it does not start.
 */
export function openConsole(
  prog: string,
  args: string[],
  opts: { title: string; env: NodeJS.ProcessEnv },
): Promise<ChildProcess> {
  const shell = process.env.ComSpec ?? "cmd.exe";
  const run = `"${shell}" /d /s /c ""${prog}" ${args.join(" ")} || pause"`;
  const child = spawn(shell, ["/d", "/s", "/c", `"start "${opts.title}" /wait ${run}"`], {
    env: opts.env,
    stdio: "ignore",
    windowsHide: true, // the shell that waits; `start` gives `prog` its own window
    windowsVerbatimArguments: true,
  });
  const { promise, resolve, reject } = Promise.withResolvers<ChildProcess>();
  child.once("spawn", () => resolve(child));
  child.once("error", reject);
  return promise;
}

const RECYCLE = [
  "$ErrorActionPreference='Stop'",
  "$f=$env:LUXEBOTS_FILE",
  "if($f.StartsWith('\\\\') -or [IO.DriveInfo]::new($f).DriveType -ne 'Fixed'){exit 3}",
  "try{[IO.File]::Open($f,'Open','Read','None').Close()}catch{exit 4}",
  "[void][Reflection.Assembly]::LoadWithPartialName('Microsoft.VisualBasic')",
  "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f,'OnlyErrorDialogs','SendToRecycleBin')",
].join(";");

/**
 * Put the file at `file` (a full path) into Windows' Recycle Bin; it rejects with the reason, in words for people, when it
 * stays where it is. A drive with no bin (a network folder, a USB stick) is refused: Windows would delete it for good there.
 * ponytail: Windows only, and a file larger than its drive's bin, or a bin switched off, is deleted for good.
 */
export async function recycle(file: string): Promise<void> {
  if (process.platform !== "win32")
    throw new OperatingSystemError("Files are deleted here on Windows only.");
  const { code, output } = await runToEnd(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", RECYCLE],
    { env: { ...process.env, LUXEBOTS_FILE: file }, ms: 30_000 },
  );
  if (code === 3)
    throw new OperatingSystemError("This drive has no Recycle Bin. Delete the file in Explorer.");
  if (code === 4)
    throw new OperatingSystemError("Another program has this file open. Close it there first.");
  if (code !== 0) throw new OperatingSystemError(output.trim() || "Windows did not delete it.");
}

/** Open `url` in the machine's browser; nothing happens where there is none. */
export function openBrowser(url: string): void {
  const [cmd, args]: [string, string[]] =
    process.platform === "win32"
      ? ["explorer.exe", [url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(cmd, args, { stdio: "ignore", windowsHide: true, detached: true });
  child.on("error", () => {}); // no browser: the caller has printed or shown the address
  child.unref();
}

/** Resolves when `proc` has ended (at once if it already has). */
export function whenExited(proc: ChildProcess): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  if (proc.exitCode !== null || proc.signalCode !== null) resolve();
  else proc.once("exit", () => resolve());
  return promise;
}

/** How long a process tree gets to end after SIGTERM before `stop` sends SIGKILL (POSIX). */
export const STOP_GRACE_MS = 5000;

/**
 * The whole process tree: the server is usually a child of the command (npm -> node).
 * Windows: `taskkill /F`. POSIX: SIGTERM to the process group, then SIGKILL to it once
 * `graceMs` has passed, so a child that ignores SIGTERM cannot hold `stop` forever.
 * ponytail: the group gets the SIGKILL even when the leader ended in time, which also ends
 * a straggler that was still shutting down gracefully.
 */
export async function stopProcessTree(proc: ChildProcess, graceMs = STOP_GRACE_MS): Promise<void> {
  const ended = whenExited(proc);
  if (proc.exitCode === null && proc.signalCode === null) {
    if (process.platform === "win32") {
      await promisify(execFile)("taskkill", ["/T", "/F", "/PID", String(proc.pid)], {
        windowsHide: true,
      }).catch(() => undefined);
      proc.kill();
    } else {
      const group = -(proc.pid as number);
      const signalGroup = (sig: NodeJS.Signals) => {
        try {
          process.kill(group, sig);
        } catch {
          // the group is gone already
        }
      };
      signalGroup("SIGTERM");
      await withTimeout(ended, graceMs).catch(() => undefined);
      signalGroup("SIGKILL");
    }
  }
  await ended;
}

/** How often `exec` hands over what a child printed since the last time. */
const OUTPUT_POLL_MS = 500;

/**
 * Run `prog` to its end: its exit code (null: ended by a signal) and what it printed, stdout
 * and stderr together. Rejects (an OSError) when it cannot start, with a TimeoutError after
 * `ms`, or with an abort error when `signal` aborts; in the last two the whole tree is stopped first.
 * `onOutput` gets what it printed as it prints: only the part not handed over before, in order.
 * It is called every 500 ms, with "" when nothing new came (a caller holding something back
 * gets its turn), and once at the end when something is left. A throw in it is ignored.
 */
export async function runToEnd(
  prog: string,
  args: string[],
  opts: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    ms: number;
    signal?: AbortSignal;
    onOutput?: (text: string) => void;
  },
): Promise<{ code: number | null; output: string }> {
  const out = outputFile();
  const hand = (final: boolean): void => {
    const text = out.fresh();
    if (final && text === "") return;
    try {
      opts.onOutput?.(text);
    } catch {
      // a listener's fault must not end the run, nor replace the error that ended it
    }
  };
  let poll: NodeJS.Timeout | undefined;
  try {
    const proc = await launch(prog, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["ignore", out.fd, out.fd],
    });
    if (opts.onOutput) poll = setInterval(() => hand(false), OUTPUT_POLL_MS);
    try {
      await untilAborted(withTimeout(whenExited(proc), opts.ms), opts.signal);
    } catch (e) {
      await stopProcessTree(proc);
      throw e;
    } finally {
      clearInterval(poll);
      if (opts.onOutput) hand(true);
    }
    return { code: proc.exitCode, output: out.read() };
  } finally {
    out.dispose();
  }
}
