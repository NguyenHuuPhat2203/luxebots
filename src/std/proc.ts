import { type ChildProcess, execFile, type StdioOptions, spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";
import { untilAborted, withTimeout } from "./aio.ts";
import { SystemFailureError } from "./errors.ts";

interface LaunchOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdio: StdioOptions;
}

function whenSpawned(child: ChildProcess): Promise<ChildProcess> {
  const { promise, resolve, reject } = Promise.withResolvers<ChildProcess>();
  child.once("spawn", () => resolve(child));
  child.once("error", reject);
  return promise;
}

export function windowsProgram(location: string): string {
  return path.win32.join(process.env.SystemRoot || "C:\\Windows", location);
}

export const windowsPowershell = (): string =>
  windowsProgram("System32\\WindowsPowerShell\\v1.0\\powershell.exe");

function commandShell(): string {
  return process.env.ComSpec ?? windowsProgram("System32\\cmd.exe");
}

export function launch(
  program: string,
  args: string[],
  options: LaunchOptions,
): Promise<ChildProcess> {
  const spawnOptions = {
    cwd: options.cwd,
    env: options.env,
    stdio: options.stdio,
    windowsHide: true,
    detached: process.platform !== "win32",
  };
  const isBatchFile = process.platform === "win32" && /\.(cmd|bat)$/i.test(program);
  if (!isBatchFile) return whenSpawned(spawn(program, args, spawnOptions));
  const quoted = [program, ...args]
    .map((argument) => `"${argument.replaceAll('"', '""')}"`)
    .join(" ");
  return whenSpawned(
    spawn(commandShell(), ["/d", "/s", "/c", `"${quoted}"`], {
      ...spawnOptions,
      windowsVerbatimArguments: true,
    }),
  );
}

const READ_CHUNK_BYTES: number = 64 * 1024;

export interface OutputFile {
  readonly descriptor: number;
  readonly readAll: () => string;
  readonly readNew: () => string;
  readonly dispose: () => void;
}

export function outputFile(): OutputFile {
  const folder = mkdtempSync(path.join(tmpdir(), "luxebots-out-"));
  const file = path.join(folder, "out");
  const descriptor = openSync(file, "w+");
  let privateReader: number | null = null;
  let position = 0;
  let chunk: Buffer | null = null;
  const decoder = new StringDecoder("utf8");
  let isOpen = true;
  return {
    descriptor,
    readAll: (): string => readFileSync(file).toString("utf-8"),
    readNew: (): string => {
      privateReader ??= openSync(file, "r");
      chunk ??= Buffer.alloc(READ_CHUNK_BYTES);
      let text = "";
      let count = readSync(privateReader, chunk, 0, chunk.length, position);
      while (count > 0) {
        position += count;
        text += decoder.write(chunk.subarray(0, count));
        count = readSync(privateReader, chunk, 0, chunk.length, position);
      }
      return text;
    },
    dispose: (): void => {
      if (isOpen) closeSync(descriptor);
      if (privateReader !== null) closeSync(privateReader);
      isOpen = false;
      privateReader = null;
      rmSync(folder, { recursive: true, force: true });
    },
  };
}

export function openConsole(
  program: string,
  args: string[],
  options: { title: string; env: NodeJS.ProcessEnv },
): Promise<ChildProcess> {
  const shell = commandShell();
  const holdOnFailure = `"${shell}" /d /s /c ""${program}" ${args.join(" ")} || pause"`;
  const child = spawn(
    shell,
    ["/d", "/s", "/c", `"start "${options.title}" /wait ${holdOnFailure}"`],
    { env: options.env, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true },
  );
  return whenSpawned(child);
}

const NO_RECYCLE_BIN_EXIT: number = 3;
const FILE_IN_USE_EXIT: number = 4;
const RECYCLE_TIMEOUT_MS: number = 30_000;

const RECYCLE_SCRIPT: string = [
  "$ErrorActionPreference='Stop'",
  "$f=$env:LUXEBOTS_FILE",
  `if($f.StartsWith('\\\\') -or [IO.DriveInfo]::new($f).DriveType -ne 'Fixed'){exit ${NO_RECYCLE_BIN_EXIT}}`,
  `try{[IO.File]::Open($f,'Open','Read','None').Close()}catch{exit ${FILE_IN_USE_EXIT}}`,
  "[void][Reflection.Assembly]::LoadWithPartialName('Microsoft.VisualBasic')",
  "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f,'OnlyErrorDialogs','SendToRecycleBin')",
].join(";");

const RECYCLE_REFUSALS: ReadonlyMap<number | null, string> = new Map<number | null, string>([
  [NO_RECYCLE_BIN_EXIT, "This drive has no Recycle Bin. Delete the file in Explorer."],
  [FILE_IN_USE_EXIT, "Another program has this file open. Close it there first."],
]);

export async function recycle(file: string): Promise<void> {
  if (process.platform !== "win32")
    throw new SystemFailureError("Files are deleted here on Windows only.");
  const { exitCode, output } = await runToEnd(
    windowsPowershell(),
    ["-NoProfile", "-NonInteractive", "-Command", RECYCLE_SCRIPT],
    { env: { ...process.env, LUXEBOTS_FILE: file }, timeoutMs: RECYCLE_TIMEOUT_MS },
  );
  if (exitCode === 0) return;
  const refusal = RECYCLE_REFUSALS.get(exitCode) ?? (output.trim() || "Windows did not delete it.");
  throw new SystemFailureError(refusal);
}

function browserOpener(): string {
  if (process.platform === "win32") return windowsProgram("explorer.exe");
  return process.platform === "darwin" ? "open" : "xdg-open";
}

function ignoreFailure(): void {}

export function openBrowser(url: string): void {
  const child = spawn(browserOpener(), [url], {
    stdio: "ignore",
    windowsHide: true,
    detached: true,
  });
  child.on("error", ignoreFailure);
  child.unref();
}

function hasEnded(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

export function whenExited(child: ChildProcess): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  if (hasEnded(child)) resolve();
  else child.once("exit", () => resolve());
  return promise;
}

export const STOP_GRACE_MS: number = 5000;

async function killWindowsTree(child: ChildProcess): Promise<void> {
  const taskkill = windowsProgram("System32\\taskkill.exe");
  await promisify(execFile)(taskkill, ["/T", "/F", "/PID", String(child.pid)], {
    windowsHide: true,
  }).catch(ignoreFailure);
  child.kill();
}

function signalIfAlive(group: number, signal: NodeJS.Signals): void {
  try {
    process.kill(group, signal);
  } catch {
    return;
  }
}

async function killProcessGroup(
  child: ChildProcess,
  { ended, graceMs }: { ended: Promise<void>; graceMs: number },
): Promise<void> {
  const group = -Number(child.pid);
  signalIfAlive(group, "SIGTERM");
  await withTimeout(ended, graceMs).catch(ignoreFailure);
  signalIfAlive(group, "SIGKILL");
}

export async function stopProcessTree(
  child: ChildProcess,
  graceMs: number = STOP_GRACE_MS,
): Promise<void> {
  const ended = whenExited(child);
  if (!hasEnded(child)) {
    if (process.platform === "win32") await killWindowsTree(child);
    else await killProcessGroup(child, { ended, graceMs });
  }
  await ended;
}

const OUTPUT_POLL_MS: number = 500;

interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
  onOutput?: (text: string) => void;
}

interface RunResult {
  exitCode: number | null;
  output: string;
}

function callIgnoringListenerFailure(listener: (text: string) => void, text: string): void {
  try {
    listener(text);
  } catch {
    return;
  }
}

async function waitReportingOutput(
  child: ChildProcess,
  file: OutputFile,
  options: RunOptions,
): Promise<void> {
  const { onOutput, timeoutMs, signal } = options;
  const handOver = (isFinal: boolean): void => {
    const text = file.readNew();
    if (onOutput && !(isFinal && text === "")) callIgnoringListenerFailure(onOutput, text);
  };
  const poll = onOutput ? setInterval(() => handOver(false), OUTPUT_POLL_MS) : undefined;
  try {
    await untilAborted(withTimeout(whenExited(child), timeoutMs), signal);
  } catch (error) {
    await stopProcessTree(child);
    throw error;
  } finally {
    clearInterval(poll);
    if (onOutput) handOver(true);
  }
}

export async function runToEnd(
  program: string,
  args: string[],
  options: RunOptions,
): Promise<RunResult> {
  const file = outputFile();
  try {
    const child = await launch(program, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", file.descriptor, file.descriptor],
    });
    await waitReportingOutput(child, file, options);
    return { exitCode: child.exitCode, output: file.readAll() };
  } finally {
    file.dispose();
  }
}
