/**
 * What the processes this one started use of the machine: the agents and the commands they run. Windows has no cheap
 * way to ask from Node, so one PowerShell answers a line per question, and ends when nobody has asked for a while.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { cpus, freemem, totalmem } from "node:os";
import type { UsageBody, UsageRow } from "../core/wire.ts";
import { runToEnd } from "./proc.ts";

/** One process of the machine: `ms`, the CPU time it has used so far; `ram` in bytes. */
export interface ProcessInfo {
  readonly pid: number;
  readonly parent: number;
  readonly ram: number;
  readonly ms: number;
  /** its command line, or its name where that is not told */
  readonly line: string;
}

const ANSWER_MS = 15_000;
const IDLE_MS = 20_000;
/** The end of one answer of the PowerShell; a command line cannot hold it, its tabs and breaks being spaces. */
const END = "\t";

const LISTER = [
  "[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false",
  "while($null -ne [Console]::In.ReadLine()){",
  "foreach($p in Get-CimInstance -Query 'SELECT ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime,Name,CommandLine FROM Win32_Process'){",
  "$l=if($p.CommandLine){$p.CommandLine}else{$p.Name}",
  '[Console]::Out.Write(("{0}`t{1}`t{2}`t{3}`t{4}`n" -f $p.ProcessId,$p.ParentProcessId,$p.WorkingSetSize,[math]::Floor(($p.KernelModeTime+$p.UserModeTime)/10000),($l -replace "[\\t\\r\\n]"," ")))}',
  '[Console]::Out.Write("`t`n");[Console]::Out.Flush()}',
].join("\n");

const asProc = (line: string): ProcessInfo => {
  const [pid, parent, ram, ms, ...rest] = line.split("\t");
  return { pid: +pid, parent: +parent, ram: +ram, ms: +ms, line: rest.join(" ") };
};

/** `[[dd-]hh:]mm:ss[.cc]` of `ps` in milliseconds. */
export function psTimeToMs(t: string): number {
  const [clock, days = "0"] = t.split("-").reverse();
  const s = clock.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  return Math.round((Number(days) * 86_400 + s) * 1000);
}

/** Every process of the machine, on Windows through one PowerShell that is kept while it is asked. */
class Lister {
  private child: ChildProcess | null = null;
  private idle: NodeJS.Timeout | undefined;

  async list(): Promise<ProcessInfo[]> {
    return process.platform === "win32" ? this.windows() : posix();
  }

  private windows(): Promise<ProcessInfo[]> {
    const child = this.child ?? this.start();
    clearTimeout(this.idle);
    const { promise, resolve } = Promise.withResolvers<ProcessInfo[]>();
    let text = "";
    const done = (procs: ProcessInfo[], over = false) => {
      clearTimeout(limit);
      child.stdout?.off("data", hear);
      child.off("exit", gone);
      if (over) this.stop();
      this.idle = setTimeout(() => this.stop(), IDLE_MS).unref();
      resolve(procs);
    };
    const hear = (piece: string) => {
      text += piece;
      if (!text.endsWith(`\n${END}\n`)) return;
      done(text.slice(0, -3).split("\n").map(asProc));
    };
    const gone = () => done([], true);
    const limit = setTimeout(gone, ANSWER_MS);
    child.stdout?.on("data", hear);
    child.once("exit", gone);
    child.stdin?.write("\n");
    return promise;
  }

  private start(): ChildProcess {
    const { PSModulePath: _other, ...env } = process.env; // PowerShell 7's, where that started us: Windows' own finds its modules without
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", LISTER], {
      env,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    child.stdout?.setEncoding("utf-8");
    child.stdin?.on("error", () => {}); // it ended: `exit` says so
    child.on("error", () => child.emit("exit"));
    this.child = child;
    return child;
  }

  private stop(): void {
    clearTimeout(this.idle);
    this.child?.stdin?.end(); // it reads the end of its input, and ends
    this.child?.kill();
    this.child = null;
  }
}

async function posix(): Promise<ProcessInfo[]> {
  const { output } = await runToEnd("ps", ["-axo", "pid=,ppid=,rss=,time=,args="], {
    ms: ANSWER_MS,
  });
  return output.split("\n").flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l);
    return m === null
      ? []
      : [{ pid: +m[1], parent: +m[2], ram: +m[3] * 1024, ms: psTimeToMs(m[4]), line: m[5] }];
  });
}

/** A command line as a person knows it: the program without its folder, then what it was given. */
export function displayNameOf(line: string): string {
  const m = /^\s*(?:"([^"]*)"|(\S+))\s*(.*)$/s.exec(line);
  if (m === null) return line;
  const program = (m[1] ?? m[2])
    .split(/[\\/]/)
    .at(-1)
    ?.replace(/\.exe$/i, "");
  if (program === "claude") return "Claude Code";
  return `${program} ${m[3]}`.trim().slice(0, 200);
}

/** What is worth a line of its own: 50 MB, or 2% of the machine's processors. */
const BIG = 50 * 1024 * 1024;
const BUSY = 2;
const ROWS = 6;

/**
 * What the processes under `root` use, `root` itself left out; null: it has none. `before`: the CPU time of each process
 * `elapsed` ms ago (null: not known, so no share is told).
 * ponytail: a command that outlives the shell that started it hangs under no one, and is not counted.
 */
export function usageOf(
  all: readonly ProcessInfo[],
  root: number,
  before: { ms: ReadonlyMap<number, number>; elapsed: number; cores: number } | null,
): Pick<UsageBody, "rows" | "more" | "cpu" | "ram"> | null {
  const under = new Map<number, ProcessInfo[]>();
  for (const p of all) under.set(p.parent, [...(under.get(p.parent) ?? []), p]);
  const mine: ProcessInfo[] = [];
  const seen = new Set([root]);
  const walk = [root];
  for (let at = walk.pop(); at !== undefined; at = walk.pop()) {
    for (const p of under.get(at) ?? []) {
      if (seen.has(p.pid)) continue;
      seen.add(p.pid);
      mine.push(p);
      walk.push(p.pid);
    }
  }
  if (mine.length === 0) return null;
  const share = (p: ProcessInfo) => {
    const was = before?.ms.get(p.pid);
    if (!before || was === undefined || before.elapsed <= 0) return 0;
    return Math.max(0, ((p.ms - was) / before.elapsed / before.cores) * 100);
  };
  const rows = new Map<string, UsageRow>();
  for (const p of mine) {
    const name = displayNameOf(p.line);
    const row = rows.get(name) ?? { name, cpu: 0, ram: 0 };
    rows.set(name, { name, cpu: row.cpu + share(p), ram: row.ram + p.ram });
  }
  const each = [...rows.values()].sort((a, b) => b.ram - a.ram);
  const shown = each.filter((r) => r.ram >= BIG || r.cpu >= BUSY).slice(0, ROWS);
  const sum = (of: (r: UsageRow) => number) => each.reduce((n, r) => n + of(r), 0);
  return {
    rows: shown,
    more: each.length - shown.length,
    cpu: before === null ? null : sum((r) => r.cpu),
    ram: sum((r) => r.ram),
  };
}

/** What luxebots' agents and their commands use of this machine. */
export class MachineUsage {
  private readonly lister = new Lister();
  private before: { ms: Map<number, number>; at: number } | null = null;
  private asked: Promise<UsageBody | null> | null = null;

  /** Null: nothing runs. Two who ask at once share one answer. */
  view(): Promise<UsageBody | null> {
    this.asked ??= this.read().finally(() => {
      this.asked = null;
    });
    return this.asked;
  }

  private async read(): Promise<UsageBody | null> {
    const all = await this.lister.list();
    const at = performance.now();
    const was = this.before;
    // after a pause the share would be of the whole of it: only a recent look counts
    const recent = was !== null && at - was.at < IDLE_MS;
    this.before = { ms: new Map(all.map((p) => [p.pid, p.ms])), at };
    const used = usageOf(
      all.filter((p) => !p.line.includes("SELECT ProcessId,ParentProcessId,WorkingSetSize")),
      process.pid,
      recent ? { ms: was.ms, elapsed: at - was.at, cores: cpus().length } : null,
    );
    return used && { ...used, total: totalmem(), free: freemem() };
  }
}
