/**
 * Who runs the app on this home: one process at a time, and it says so in `<home>/server.json`
 * (its pid, its port, and whether it is the server or a terminal chat) from the moment it listens
 * until it stops. A record whose process is gone says nothing: it counts only while luxebots
 * answers on its port.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { homeDir } from "../core/home.ts";

export interface ServerRecord {
  readonly pid: number;
  readonly port: number;
  /** the server (`luxebots`, `luxebots serve`) or a terminal chat that runs the app itself */
  readonly kind: "server" | "chat";
}

const recordFile = (): string => path.join(homeDir(), "server.json");

/** The record as it is on disk, live or not; null when there is none, or it is no record. */
export function readRecord(): ServerRecord | null {
  try {
    const read: unknown = JSON.parse(readFileSync(recordFile(), "utf-8"));
    if (typeof read !== "object" || read === null) return null;
    const { pid, port, kind } = read as Record<string, unknown>;
    if (!Number.isInteger(pid) || !Number.isInteger(port)) return null;
    if (kind !== "server" && kind !== "chat") return null;
    return { pid: Number(pid), port: Number(port), kind };
  } catch {
    return null; // no file, or not JSON
  }
}

export function writeRecord(record: ServerRecord): void {
  mkdirSync(homeDir(), { recursive: true });
  writeFileSync(recordFile(), JSON.stringify(record), "utf-8");
}

/** Remove the record when it is `pid`'s: a later process may have written its own. */
export function dropRecord(pid: number): void {
  if (readRecord()?.pid === pid) rmSync(recordFile(), { force: true });
}

/** Whether luxebots answers on `port`: a personal install with its status, a company server with a refusal of a keyless call. */
export async function luxebotsAt(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/status`, {
      signal: AbortSignal.timeout(2000),
    });
    if (res.status === 401) return true;
    const body: unknown = res.ok ? await res.json() : null;
    return typeof body === "object" && body !== null && "repo" in body;
  } catch {
    return false;
  }
}

/** Whether a process with this pid exists (one we may not signal still exists). */
function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e instanceof Error && "code" in e && e.code === "EPERM";
  }
}

/** The record, when its process exists and luxebots answers where it says: a record a hard kill left, or one whose port another server took over, is none. */
export async function liveRecord(): Promise<ServerRecord | null> {
  const record = readRecord();
  return record !== null && processExists(record.pid) && (await luxebotsAt(record.port))
    ? record
    : null;
}

/** What holds the home, for a message. */
export function holder(record: ServerRecord): string {
  return `${record.kind === "chat" ? "a terminal chat" : "a server"} (pid ${record.pid}) on port ${record.port}`;
}

/** The home could not be claimed: the caller refuses to start, in one line. */
export class ClaimError extends Error {}

/** Another process holds the home. */
export class HomeTaken extends ClaimError {
  readonly record: ServerRecord;

  constructor(record: ServerRecord) {
    super(`this home is already served by ${holder(record)}`);
    this.record = record;
  }
}

/**
 * Write `record` as the home's, unless a live record names another process: then it throws
 * `HomeTaken` and the record is left as it is. The file is made with `wx`, so two processes
 * that start together cannot both write it; a stale record or our own is replaced. The caller
 * listens on `record.port` already: a record that names this very port is answered by this
 * process, so it is stale whatever its pid (a hard kill left it, and the pid went to another
 * process since). A record that is not judged stale is never written over: when three tries
 * lose the file to other starters, it throws an error that names it.
 */
export async function claimHome(record: ServerRecord): Promise<void> {
  mkdirSync(homeDir(), { recursive: true });
  for (let tries = 0; ; tries++) {
    try {
      writeFileSync(recordFile(), JSON.stringify(record), { encoding: "utf-8", flag: "wx" });
      return;
    } catch (e) {
      if (!(e instanceof Error && "code" in e && e.code === "EEXIST")) throw e;
    }
    if (tries === 3) {
      throw new ClaimError(
        `cannot claim this home: ${recordFile()} was taken again and again by other starters`,
      );
    }
    const seen = JSON.stringify(readRecord());
    const there = await liveRecord();
    if (there !== null && there.pid !== process.pid && there.port !== record.port) {
      throw new HomeTaken(there);
    }
    // judged stale a moment ago: another starter may have claimed the home since, and its
    // record is not ours to remove
    if (JSON.stringify(readRecord()) === seen) rmSync(recordFile(), { force: true });
  }
}
