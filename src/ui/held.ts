/**
 * Who runs the app on this home: one process at a time, and it says so in `<home>/server.json`
 * (its pid, its port, and whether it is the server or a terminal chat) from the moment it listens
 * until it stops. A record whose process is gone says nothing: it counts only while luxebots
 * answers on its port.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { home } from "../home.ts";

export interface Held {
  readonly pid: number;
  readonly port: number;
  /** the server (`luxebots`, `luxebots serve`) or a terminal chat that runs the app itself */
  readonly kind: "server" | "chat";
}

const file = (): string => path.join(home(), "server.json");

/** The record as it is on disk, live or not; null when there is none, or it is no record. */
export function readHeld(): Held | null {
  try {
    const held: unknown = JSON.parse(readFileSync(file(), "utf-8"));
    if (typeof held !== "object" || held === null) return null;
    const { pid, port, kind } = held as Record<string, unknown>;
    if (!Number.isInteger(pid) || !Number.isInteger(port)) return null;
    if (kind !== "server" && kind !== "chat") return null;
    return { pid: Number(pid), port: Number(port), kind };
  } catch {
    return null; // no file, or not JSON
  }
}

export function writeHeld(held: Held): void {
  mkdirSync(home(), { recursive: true });
  writeFileSync(file(), JSON.stringify(held), "utf-8");
}

/** Remove the record when it is `pid`'s: a later process may have written its own. */
export function dropHeld(pid: number): void {
  if (readHeld()?.pid === pid) rmSync(file(), { force: true });
}

/** Whether luxebots answers on `port`: a personal install with its status, a company server with a refusal of a keyless call. */
export async function answers(port: number): Promise<boolean> {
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
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e instanceof Error && "code" in e && e.code === "EPERM";
  }
}

/** The record, when its process exists and luxebots answers where it says: a record a hard kill left, or one whose port another server took over, is none. */
export async function liveHeld(): Promise<Held | null> {
  const held = readHeld();
  return held !== null && alive(held.pid) && (await answers(held.port)) ? held : null;
}

/** What holds the home, for a message. */
export function holder(held: Held): string {
  return `${held.kind === "chat" ? "a terminal chat" : "a server"} (pid ${held.pid}) on port ${held.port}`;
}

/** The home could not be claimed: the caller refuses to start, in one line. */
export class ClaimError extends Error {}

/** Another process holds the home. */
export class HeldElsewhere extends ClaimError {
  readonly held: Held;

  constructor(held: Held) {
    super(`this home is already served by ${holder(held)}`);
    this.held = held;
  }
}

/**
 * Write `held` as the home's record, unless a live record names another process: then it throws
 * `HeldElsewhere` and the record is left as it is. The file is made with `wx`, so two processes
 * that start together cannot both write it; a stale record or our own is replaced. The caller
 * listens on `held.port` already: a record that names this very port is answered by this
 * process, so it is stale whatever its pid (a hard kill left it, and the pid went to another
 * process since). A record that is not judged stale is never written over: when three tries
 * lose the file to other starters, it throws an error that names it.
 */
export async function claimHeld(held: Held): Promise<void> {
  mkdirSync(home(), { recursive: true });
  for (let tries = 0; ; tries++) {
    try {
      writeFileSync(file(), JSON.stringify(held), { encoding: "utf-8", flag: "wx" });
      return;
    } catch (e) {
      if (!(e instanceof Error && "code" in e && e.code === "EEXIST")) throw e;
    }
    if (tries === 3) {
      throw new ClaimError(
        `cannot claim this home: ${file()} was taken again and again by other starters`,
      );
    }
    const seen = JSON.stringify(readHeld());
    const there = await liveHeld();
    if (there !== null && there.pid !== process.pid && there.port !== held.port) {
      throw new HeldElsewhere(there);
    }
    // judged stale a moment ago: another starter may have claimed the home since, and its
    // record is not ours to remove
    if (JSON.stringify(readHeld()) === seen) rmSync(file(), { force: true });
  }
}
