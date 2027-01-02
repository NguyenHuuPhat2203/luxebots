import { type ChildProcess, spawn } from "node:child_process";
import { cpus, freemem, totalmem } from "node:os";
import { runToEnd, windowsPowershell } from "./proc.ts";

export interface ProcessInfo {
  readonly pid: number;
  readonly parentPid: number;
  readonly ramBytes: number;
  readonly cpuMs: number;
  readonly commandLine: string;
}

export interface ProcessGroupUsage {
  name: string;
  cpu: number;
  ramBytes: number;
}

export interface UsageReading {
  rows: ProcessGroupUsage[];
  more: number;
  cpu: number | null;
  ramBytes: number;
  totalBytes: number;
  freeBytes: number;
}

const ANSWER_TIMEOUT_MS: number = 15_000;
const LISTER_IDLE_MS: number = 20_000;
const MAX_SHARE_GAP_MS: number = 20_000;
const ANSWER_END: string = "\t";
const PROCESS_QUERY: string = "SELECT ProcessId,ParentProcessId,WorkingSetSize";

const PROCESS_LIST_SCRIPT: string = [
  "[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false",
  "while($null -ne [Console]::In.ReadLine()){",
  `foreach($p in Get-CimInstance -Query '${PROCESS_QUERY},KernelModeTime,UserModeTime,Name,CommandLine FROM Win32_Process'){`,
  "$l=if($p.CommandLine){$p.CommandLine}else{$p.Name}",
  '[Console]::Out.Write(("{0}`t{1}`t{2}`t{3}`t{4}`n" -f $p.ProcessId,$p.ParentProcessId,$p.WorkingSetSize,[math]::Floor(($p.KernelModeTime+$p.UserModeTime)/10000),($l -replace "[\\t\\r\\n]"," ")))}',
  '[Console]::Out.Write("`t`n");[Console]::Out.Flush()}',
].join("\n");

function processOfLine(line: string): ProcessInfo {
  const [pid, parentPid, ramBytes, cpuMs, ...rest] = line.split("\t");
  return {
    pid: Number(pid),
    parentPid: Number(parentPid),
    ramBytes: Number(ramBytes),
    cpuMs: Number(cpuMs),
    commandLine: rest.join(" "),
  };
}

export function psTimeToMs(time: string): number {
  const [clock, days = "0"] = time.split("-").reverse();
  const seconds = clock.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  return Math.round((Number(days) * 86_400 + seconds) * 1000);
}

function answerOf(child: ChildProcess): Promise<ProcessInfo[] | null> {
  const { promise, resolve } = Promise.withResolvers<ProcessInfo[] | null>();
  const terminator = `\n${ANSWER_END}\n`;
  let text = "";
  const settle = (processes: ProcessInfo[] | null): void => {
    clearTimeout(limit);
    child.stdout?.off("data", hear);
    child.off("exit", fail);
    resolve(processes);
  };
  const hear = (piece: string): void => {
    text += piece;
    if (!text.endsWith(terminator)) return;
    settle(text.slice(0, -terminator.length).split("\n").map(processOfLine));
  };
  const fail = (): void => settle(null);
  const limit = setTimeout(fail, ANSWER_TIMEOUT_MS);
  child.stdout?.on("data", hear);
  child.once("exit", fail);
  child.stdin?.write("\n");
  return promise;
}

function ignoreFailure(): void {}

class Lister {
  private child: ChildProcess | null = null;
  private idle: NodeJS.Timeout | undefined;

  async list(): Promise<ProcessInfo[]> {
    return process.platform === "win32" ? this.listOnWindows() : listOnPosix();
  }

  private async listOnWindows(): Promise<ProcessInfo[]> {
    const child = this.child ?? this.start();
    clearTimeout(this.idle);
    const processes = await answerOf(child);
    if (processes === null) this.stop();
    this.idle = setTimeout(() => this.stop(), LISTER_IDLE_MS).unref();
    return processes ?? [];
  }

  private start(): ChildProcess {
    const { PSModulePath: _pwsh7Modules, ...windowsPowershellEnv } = process.env;
    const child = spawn(
      windowsPowershell(),
      ["-NoProfile", "-NonInteractive", "-Command", PROCESS_LIST_SCRIPT],
      { env: windowsPowershellEnv, stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
    );
    child.stdout?.setEncoding("utf-8");
    child.stdin?.on("error", ignoreFailure);
    child.on("error", () => child.emit("exit"));
    this.child = child;
    return child;
  }

  private stop(): void {
    clearTimeout(this.idle);
    this.child?.stdin?.end();
    this.child?.kill();
    this.child = null;
  }
}

async function listOnPosix(): Promise<ProcessInfo[]> {
  const { output } = await runToEnd("ps", ["-axo", "pid=,ppid=,rss=,time=,args="], {
    timeoutMs: ANSWER_TIMEOUT_MS,
  });
  return output.split("\n").flatMap((line: string): ProcessInfo[] => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (match === null) return [];
    const [, pid, parentPid, ramKib, time, commandLine] = match;
    return [
      {
        pid: Number(pid),
        parentPid: Number(parentPid),
        ramBytes: Number(ramKib) * 1024,
        cpuMs: psTimeToMs(time),
        commandLine,
      },
    ];
  });
}

const MAX_NAME_CHARS: number = 200;

export function displayNameOf(commandLine: string): string {
  const match = /^\s*(?:"([^"]*)"|(\S+))\s*(.*)$/s.exec(commandLine);
  if (match === null) return commandLine;
  const program = (match[1] ?? match[2])
    .split(/[\\/]/)
    .at(-1)
    ?.replace(/\.exe$/i, "");
  if (program === "claude") return "Claude Code";
  return `${program} ${match[3]}`.trim().slice(0, MAX_NAME_CHARS);
}

const BIG_RAM_BYTES: number = 50 * 1024 * 1024;
const BUSY_CPU_PERCENT: number = 2;
const MAX_ROWS: number = 6;

interface EarlierLook {
  readonly cpuMsByPid: ReadonlyMap<number, number>;
  readonly elapsedMs: number;
  readonly cores: number;
}

function descendantsOf(all: readonly ProcessInfo[], root: number): ProcessInfo[] {
  const childrenByParent = new Map<number, ProcessInfo[]>();
  for (const entry of all) {
    const siblings = childrenByParent.get(entry.parentPid);
    if (siblings) siblings.push(entry);
    else childrenByParent.set(entry.parentPid, [entry]);
  }
  const descendants: ProcessInfo[] = [];
  const seen = new Set([root]);
  const pending = [root];
  for (let pid = pending.pop(); pid !== undefined; pid = pending.pop()) {
    for (const entry of childrenByParent.get(pid) ?? []) {
      if (seen.has(entry.pid)) continue;
      seen.add(entry.pid);
      descendants.push(entry);
      pending.push(entry.pid);
    }
  }
  return descendants;
}

function cpuPercentOf(entry: ProcessInfo, before: EarlierLook | null): number {
  const earlierMs = before?.cpuMsByPid.get(entry.pid);
  if (!before || earlierMs === undefined || before.elapsedMs <= 0) return 0;
  return Math.max(0, ((entry.cpuMs - earlierMs) / before.elapsedMs / before.cores) * 100);
}

function rowsOf(
  processes: readonly ProcessInfo[],
  before: EarlierLook | null,
): ProcessGroupUsage[] {
  const rows = new Map<string, ProcessGroupUsage>();
  for (const entry of processes) {
    const name = displayNameOf(entry.commandLine);
    const row = rows.get(name) ?? { name, cpu: 0, ramBytes: 0 };
    rows.set(name, {
      name,
      cpu: row.cpu + cpuPercentOf(entry, before),
      ramBytes: row.ramBytes + entry.ramBytes,
    });
  }
  return [...rows.values()].sort((first, second) => second.ramBytes - first.ramBytes);
}

function totalOf(rows: readonly ProcessGroupUsage[], field: "cpu" | "ramBytes"): number {
  return rows.reduce((sum, row) => sum + row[field], 0);
}

export function usageOf(
  all: readonly ProcessInfo[],
  root: number,
  before: EarlierLook | null,
): Pick<UsageReading, "rows" | "more" | "cpu" | "ramBytes"> | null {
  const descendants = descendantsOf(all, root);
  if (descendants.length === 0) return null;
  const rows = rowsOf(descendants, before);
  const shown = rows
    .filter((row) => row.ramBytes >= BIG_RAM_BYTES || row.cpu >= BUSY_CPU_PERCENT)
    .slice(0, MAX_ROWS);
  return {
    rows: shown,
    more: rows.length - shown.length,
    cpu: before === null ? null : totalOf(rows, "cpu"),
    ramBytes: totalOf(rows, "ramBytes"),
  };
}

interface Look {
  readonly cpuMsByPid: ReadonlyMap<number, number>;
  readonly lookedAtMs: number;
}

export class MachineUsage {
  private readonly lister: Lister = new Lister();
  private lastLook: Look | null = null;
  private pending: Promise<UsageReading | null> | null = null;

  view(): Promise<UsageReading | null> {
    this.pending ??= this.read().finally((): void => {
      this.pending = null;
    });
    return this.pending;
  }

  private async read(): Promise<UsageReading | null> {
    const all = await this.lister.list();
    const before = this.earlierLook(all);
    const others = all.filter((entry) => !entry.commandLine.includes(PROCESS_QUERY));
    const used = usageOf(others, process.pid, before);
    return used && { ...used, totalBytes: totalmem(), freeBytes: freemem() };
  }

  private earlierLook(all: readonly ProcessInfo[]): EarlierLook | null {
    const lookedAtMs = performance.now();
    const previous = this.lastLook;
    this.lastLook = {
      cpuMsByPid: new Map(all.map((entry) => [entry.pid, entry.cpuMs])),
      lookedAtMs,
    };
    if (previous === null || lookedAtMs - previous.lookedAtMs >= MAX_SHARE_GAP_MS) return null;
    return {
      cpuMsByPid: previous.cpuMsByPid,
      elapsedMs: lookedAtMs - previous.lookedAtMs,
      cores: cpus().length,
    };
  }
}
