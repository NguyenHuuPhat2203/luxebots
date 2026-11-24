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

/** The record, when luxebots answers where it says; a stale one is none. */
export async function liveHeld(): Promise<Held | null> {
  const held = readHeld();
  return held !== null && (await answers(held.port)) ? held : null;
}

/** What holds the home, for a message. */
export function holder(held: Held): string {
  return `${held.kind === "chat" ? "a terminal chat" : "a server"} (pid ${held.pid}) on port ${held.port}`;
}
