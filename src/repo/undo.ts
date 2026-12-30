import {
  mkdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  type Stats,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { isFile, relativeTo, resolveReal, sha256Hex } from "../std/compat.ts";
import { type FileDiff, SequenceMatcher } from "../std/difflib.ts";
import { CachedJsonFile, stampOf } from "./cache.ts";

interface KeptFile {
  readonly before: string | null;
  readonly after: string | null;
}

type Manifest = Record<string, KeptFile>;

interface Lines {
  body: string[];
  end: string[];
}

type Opcodes = ReturnType<SequenceMatcher["getOpcodes"]>;
type Opcode = Opcodes[number];

export type Endings = { from: string; to: string; lines: number }[];

export type FileChange = FileDiff & { endings: Endings };

interface Comparison {
  readonly change: FileChange;
  readonly before: Lines;
  readonly after: Lines;
  readonly opcodes: Opcodes;
}

const MTIME_SETTLE_MS = 2000;
const MAX_LINE_PAIRS = 25_000_000;
const CONTEXT_LINES = 3;

export class TaskUndo {
  private readonly folder: string;
  private readonly cwd: string;
  private readonly manifest: CachedJsonFile<Manifest>;
  private readonly comparisons: Map<string, { key: string; change: FileChange | null }> = new Map();
  private readonly hashes: Map<string, { stamp: string; hash: string }> = new Map();

  constructor(folder: string, cwd: string) {
    this.folder = folder;
    this.cwd = cwd;
    this.manifest = new CachedJsonFile(path.join(folder, "manifest.json"));
  }

  private load(): Manifest {
    return this.manifest.read({});
  }

  private blob(hash: string): string {
    return path.join(this.folder, "blobs", hash);
  }

  private hashNow(file: string): string | null {
    const full = path.join(this.cwd, file);
    return isFile(full) ? sha256Hex(readFileSync(full)) : null;
  }

  private hashOf(file: string): string | null {
    const stats = statSync(path.join(this.cwd, file), { throwIfNoEntry: false });
    if (!stats?.isFile()) return null;
    const stamp = stampOf(stats);
    const known = this.hashes.get(file);
    if (known?.stamp === stamp) return known.hash;
    const hash = this.hashNow(file);
    if (hash !== null && isSettled(stats)) this.hashes.set(file, { stamp, hash });
    else this.hashes.delete(file);
    return hash;
  }

  keep(file: string, before?: Buffer | null, replace = false): string | null {
    const posix = relativeTo(resolveReal(this.cwd), resolveReal(path.resolve(this.cwd, file)));
    if (posix === null || posix === ".") return null;
    const kept = this.load();
    const isKept = posix in kept;
    if (isKept && !replace) return null;
    const content = before === undefined ? this.contentOf(posix) : before;
    let hash: string | null = null;
    if (content !== null) {
      hash = sha256Hex(content);
      mkdirSync(path.join(this.folder, "blobs"), { recursive: true });
      writeFileSync(this.blob(hash), content);
    }
    this.manifest.write({ ...kept, [posix]: { before: hash, after: null } });
    return isKept ? null : posix;
  }

  private contentOf(file: string): Buffer | null {
    const full = path.join(this.cwd, file);
    return isFile(full) ? readFileSync(full) : null;
  }

  seal(): void {
    const kept = this.load();
    if (Object.keys(kept).length === 0) return;
    this.manifest.write(
      Object.fromEntries(
        Object.entries(kept).map(([file, record]) => [
          file,
          { ...record, after: this.hashOf(file) },
        ]),
      ),
    );
  }

  restore(): { put: string[]; left: string[] } {
    const put: string[] = [];
    const left: string[] = [];
    for (const [file, { before, after }] of Object.entries(this.load())) {
      const current = this.hashNow(file);
      if (current === before) continue;
      if (current !== after) {
        left.push(file);
        continue;
      }
      this.writeBack(file, before);
      put.push(file);
    }
    this.drop();
    return { put, left };
  }

  putBack(file: string): void {
    const { [file]: record, ...others } = this.load();
    this.writeBack(file, record.before);
    this.manifest.write(others);
  }

  kept(file: string): string | null {
    const before = this.load()[file]?.before ?? null;
    return before === null ? null : this.blob(before);
  }

  private writeBack(file: string, before: string | null): void {
    const full = path.join(this.cwd, file);
    this.hashes.delete(file);
    if (before === null) {
      unlinkSync(full);
      pruneEmptyFolders(path.dirname(full), this.cwd);
    } else {
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, readFileSync(this.blob(before)));
    }
  }

  drop(): void {
    rmSync(this.folder, { recursive: true, force: true });
  }

  files(): string[] {
    return Object.keys(this.load());
  }

  private changedFiles(): { file: string; hash: string | null; record: KeptFile }[] {
    return Object.entries(this.load())
      .map(([file, record]) => ({ file, hash: this.hashOf(file), record }))
      .filter(({ hash, record }) => hash !== record.before);
  }

  changed(): string[] {
    return this.changedFiles().map(({ file }) => file);
  }

  stamp(): string {
    return this.changedFiles()
      .map(({ file, hash }) => `${file}:${hash ?? "-"}`)
      .join("\n");
  }

  edited(): string[] {
    return this.changedFiles()
      .filter(({ hash, record }) => hash !== record.after)
      .map(({ file }) => file);
  }

  private compare(file: string, record: KeptFile): Comparison | null {
    const old = record.before ? readFileSync(this.blob(record.before)) : Buffer.alloc(0);
    const current = this.contentOf(file) ?? Buffer.alloc(0);
    if (old.includes(0) || current.includes(0)) return null;
    const before = linesOf(old.toString("utf-8"));
    const after = linesOf(current.toString("utf-8"));
    const opcodes = lineOpcodes(before.body, after.body);
    const removed: string[] = [];
    const added: string[] = [];
    for (const [tag, beforeStart, beforeEnd, afterStart, afterEnd] of opcodes) {
      if (tag === "equal") continue;
      removed.push(...before.body.slice(beforeStart, beforeEnd));
      added.push(...after.body.slice(afterStart, afterEnd));
    }
    const endings = endingChanges(before, after, opcodes);
    return { change: { file, removed, added, endings }, before, after, opcodes };
  }

  diffs(): FileChange[] {
    const changes: FileChange[] = [];
    for (const [file, record] of Object.entries(this.load())) {
      const change = this.changeOf(file, record);
      if (change !== null) changes.push(change);
    }
    return changes;
  }

  private changeOf(file: string, record: KeptFile): FileChange | null {
    const found = statSync(path.join(this.cwd, file), { throwIfNoEntry: false });
    const stats = found?.isFile() ? found : undefined;
    const key = `${record.before}|${stats ? stampOf(stats) : "-"}`;
    const known = this.comparisons.get(file);
    if (known?.key === key) return known.change;
    const change = this.compare(file, record)?.change ?? null;
    if (stats === undefined || isSettled(stats)) this.comparisons.set(file, { key, change });
    else this.comparisons.delete(file);
    return change;
  }

  patch(file: string): { lines: string[]; binary: boolean; endings: Endings } | null {
    const kept = this.load();
    if (!Object.hasOwn(kept, file)) return null;
    const comparison = this.compare(file, kept[file]);
    if (comparison === null) return { lines: [], binary: true, endings: [] };
    const { before, after, opcodes, change } = comparison;
    return {
      lines: [`--- ${file}`, `+++ ${file}`, ...unifiedHunks(before.body, after.body, opcodes)],
      binary: false,
      endings: change.endings,
    };
  }
}

function isSettled(stats: Stats): boolean {
  return Date.now() - stats.mtimeMs > MTIME_SETTLE_MS;
}

function commonEdges(before: string[], after: string[]): { head: number; tail: number } {
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < shorter - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;
  return { head, tail };
}

function replacedTag(isNothingRemoved: boolean, isNothingAdded: boolean): Opcode[0] {
  if (isNothingRemoved) return "insert";
  return isNothingAdded ? "delete" : "replace";
}

function lineOpcodes(before: string[], after: string[]): Opcodes {
  if (before.length * after.length <= MAX_LINE_PAIRS) {
    return new SequenceMatcher(before, after, false).getOpcodes();
  }
  const { head, tail } = commonEdges(before, after);
  const beforeEnd = before.length - tail;
  const afterEnd = after.length - tail;
  const middle = replacedTag(beforeEnd === head, afterEnd === head);
  const steps: Opcodes = [
    ["equal", 0, head, 0, head],
    [middle, head, beforeEnd, head, afterEnd],
    ["equal", beforeEnd, before.length, afterEnd, after.length],
  ];
  return steps.filter(
    ([, fromBefore, toBefore, fromAfter, toAfter]) => toBefore > fromBefore || toAfter > fromAfter,
  );
}

const CONTROL_LINE_BREAKS: string = String.fromCharCode(0x1c, 0x1d, 0x1e, 0x85, 0x2028, 0x2029);
const SPLITLINES_BREAKS = new RegExp(`(\\r\\n|[\\n\\r\\v\\f${CONTROL_LINE_BREAKS}])`);

function linesOf(text: string): Lines {
  const parts = text.split(SPLITLINES_BREAKS);
  const lines: Lines = { body: [], end: [] };
  for (let i = 0; i < parts.length; i += 2) {
    lines.body.push(parts[i]);
    lines.end.push(parts[i + 1] ?? "");
  }
  if (lines.body[lines.body.length - 1] === "" && lines.end[lines.end.length - 1] === "") {
    lines.body.pop();
    lines.end.pop();
  }
  return lines;
}

const ENDING_NAMES: Record<string, string> = {
  "\r\n": "CRLF",
  "\n": "LF",
  "\r": "CR",
  "": "no line end",
};

function endingName(ending: string): string {
  return ENDING_NAMES[ending] ?? "another line end";
}

function endingChanges(before: Lines, after: Lines, opcodes: Opcodes): Endings {
  const tally = new Map<string, Endings[number]>();
  for (const [tag, beforeStart, beforeEnd, afterStart] of opcodes) {
    if (tag !== "equal") continue;
    for (let offset = 0; offset < beforeEnd - beforeStart; offset++) {
      const oldEnding = before.end[beforeStart + offset];
      const newEnding = after.end[afterStart + offset];
      if (oldEnding === newEnding) continue;
      const change = { from: endingName(oldEnding), to: endingName(newEnding), lines: 0 };
      const key = `${change.from}>${change.to}`;
      const entry = tally.get(key) ?? change;
      entry.lines += 1;
      tally.set(key, entry);
    }
  }
  return [...tally.values()];
}

export function endingLines(endings: Endings): number {
  return endings.reduce((total, change) => total + change.lines, 0);
}

export function endingsText(endings: Endings): string {
  if (endings.length === 0) return "";
  const parts = endings.map(
    ({ from, to, lines }) => `${from} to ${to}, ${lines} line${lines === 1 ? "" : "s"}`,
  );
  return `Line endings changed: ${parts.join("; ")}`;
}

function trimContext(opcodes: Opcodes): Opcodes {
  const trimmed: Opcodes = [...opcodes];
  const [firstTag, p0, p1, q0, q1] = trimmed[0];
  if (firstTag === "equal") {
    const from = Math.max(p0, p1 - CONTEXT_LINES);
    trimmed[0] = [firstTag, from, p1, Math.max(q0, q1 - CONTEXT_LINES), q1];
  }
  const last = trimmed.length - 1;
  const [lastTag, r0, r1, s0, s1] = trimmed[last];
  if (lastTag === "equal") {
    const end = Math.min(r1, r0 + CONTEXT_LINES);
    trimmed[last] = [lastTag, r0, end, s0, Math.min(s1, s0 + CONTEXT_LINES)];
  }
  return trimmed;
}

function hunksOf(opcodes: Opcodes): Opcodes[] {
  const groups: Opcodes[] = [];
  let group: Opcodes = [];
  for (const [tag, beforeStart, beforeEnd, afterStart, afterEnd] of trimContext(opcodes)) {
    let beforeFrom = beforeStart;
    let afterFrom = afterStart;
    if (tag === "equal" && beforeEnd - beforeStart > 2 * CONTEXT_LINES) {
      group.push([
        tag,
        beforeStart,
        Math.min(beforeEnd, beforeStart + CONTEXT_LINES),
        afterStart,
        Math.min(afterEnd, afterStart + CONTEXT_LINES),
      ]);
      groups.push(group);
      group = [];
      beforeFrom = Math.max(beforeStart, beforeEnd - CONTEXT_LINES);
      afterFrom = Math.max(afterStart, afterEnd - CONTEXT_LINES);
    }
    group.push([tag, beforeFrom, beforeEnd, afterFrom, afterEnd]);
  }
  if (group.length > 0 && !(group.length === 1 && group[0][0] === "equal")) groups.push(group);
  return groups;
}

function hunkRange(start: number, end: number): string {
  const first = end === start ? start : start + 1;
  return `${first},${end - start}`;
}

function hunkLines(before: string[], after: string[], hunk: Opcodes): string[] {
  const lines: string[] = [];
  for (const [tag, beforeStart, beforeEnd, afterStart, afterEnd] of hunk) {
    const old = before.slice(beforeStart, beforeEnd);
    if (tag === "equal") {
      lines.push(...old.map((line) => ` ${line}`));
      continue;
    }
    lines.push(...old.map((line) => `-${line}`));
    lines.push(...after.slice(afterStart, afterEnd).map((line) => `+${line}`));
  }
  return lines;
}

function unifiedHunks(before: string[], after: string[], opcodes: Opcodes): string[] {
  if (opcodes.length === 0) return [];
  return hunksOf(opcodes).flatMap((hunk) => {
    const [, beforeStart, , afterStart] = hunk[0];
    const [, , beforeEnd, , afterEnd] = hunk[hunk.length - 1];
    const header = `@@ -${hunkRange(beforeStart, beforeEnd)} +${hunkRange(afterStart, afterEnd)} @@`;
    return [header, ...hunkLines(before, after, hunk)];
  });
}

function pruneEmptyFolders(folder: string, root: string): void {
  let current = folder;
  while (relativeTo(root, current) !== null && relativeTo(root, current) !== ".") {
    try {
      rmdirSync(current);
    } catch {
      return;
    }
    current = path.dirname(current);
  }
}
