import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { homeDir } from "../core/home.ts";
import { readJson, writeJson } from "../std/compat.ts";

export interface ServerRecord {
  readonly pid: number;
  readonly port: number;
  readonly kind: "server" | "chat";
}

const PROBE_TIMEOUT_MS: number = 2000;
const MAX_CLAIM_TRIES: number = 3;

const recordFile = (): string => path.join(homeDir(), "server.json");

function storedJsonOrNull(): unknown {
  try {
    return readJson<unknown>(recordFile(), null);
  } catch {
    return null;
  }
}

export function readRecord(): ServerRecord | null {
  const stored: unknown = storedJsonOrNull();
  if (typeof stored !== "object" || stored === null) return null;
  const { pid, port, kind } = stored as Record<string, unknown>;
  if (!Number.isInteger(pid) || !Number.isInteger(port)) return null;
  if (kind !== "server" && kind !== "chat") return null;
  return { pid: Number(pid), port: Number(port), kind };
}

export function writeRecord(record: ServerRecord): void {
  writeJson(recordFile(), record);
}

export function dropRecord(pid: number): void {
  if (readRecord()?.pid === pid) rmSync(recordFile(), { force: true });
}

export async function luxebotsAt(port: number): Promise<boolean> {
  try {
    const response: Response = await fetch(`http://127.0.0.1:${port}/api/status`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (response.status === 401) return true;
    const body: unknown = response.ok ? await response.json() : null;
    return typeof body === "object" && body !== null && "project" in body;
  } catch {
    return false;
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

export async function liveRecord(): Promise<ServerRecord | null> {
  const record: ServerRecord | null = readRecord();
  return record !== null && processExists(record.pid) && (await luxebotsAt(record.port))
    ? record
    : null;
}

export function holder(record: ServerRecord): string {
  return `${record.kind === "chat" ? "a terminal chat" : "a server"} (pid ${record.pid}) on port ${record.port}`;
}

export class ClaimError extends Error {}

export class HomeTaken extends ClaimError {
  readonly record: ServerRecord;

  constructor(record: ServerRecord) {
    super(`this home is already served by ${holder(record)}`);
    this.record = record;
  }
}

function createdRecordFile(record: ServerRecord): boolean {
  try {
    writeFileSync(recordFile(), JSON.stringify(record), { encoding: "utf-8", flag: "wx" });
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
    throw error;
  }
}

async function removeStaleRecord(ours: ServerRecord): Promise<void> {
  const before: string = JSON.stringify(readRecord());
  const live: ServerRecord | null = await liveRecord();
  if (live !== null && live.pid !== process.pid && live.port !== ours.port) {
    throw new HomeTaken(live);
  }
  if (JSON.stringify(readRecord()) === before) rmSync(recordFile(), { force: true });
}

export async function claimHome(record: ServerRecord): Promise<void> {
  mkdirSync(homeDir(), { recursive: true });
  for (let tries: number = 0; ; tries++) {
    if (createdRecordFile(record)) return;
    if (tries === MAX_CLAIM_TRIES) {
      throw new ClaimError(
        `cannot claim this home: ${recordFile()} was taken again and again by other starters`,
      );
    }
    await removeStaleRecord(record);
  }
}
