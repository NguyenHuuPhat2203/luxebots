import { createHash } from "node:crypto";
import { constants, createReadStream, type Stats } from "node:fs";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataFiles } from "../repo/repo.ts";
import { Lock } from "../std/aio.ts";
import { readJson, writeJson } from "../std/files.ts";

interface FileState {
  size: number;
  at: number;
  copy: boolean;
}

interface Index {
  files: Record<string, FileState>;
  made: string[];
}

export type Changed = (file: string, before: Buffer | null) => void;

export interface DataTurn {
  readonly uncopied: string[];
  before(commandId: string): Promise<void>;
  after(commandId: string, isOver: boolean, changed: Changed): Promise<void>;
  end(changed: Changed): Promise<void>;
}

export interface CopyLimits {
  each: number;
  all: number;
}

interface TurnStart {
  since: number;
}

const LIMITS: CopyLimits = { each: 256 * 1024 * 1024, all: 2 * 1024 * 1024 * 1024 };
const GONE_SIZE = -1;
const GONE: FileState = { size: GONE_SIZE, at: 0, copy: false };
const UNREADABLE_CODES: ReadonlySet<string> = new Set([
  "ENOENT",
  "ENOTDIR",
  "EBUSY",
  "EPERM",
  "EACCES",
]);
const COPY_NAME_LENGTH = 32;

function rethrowUnlessUnreadable(error: unknown): void {
  const code: unknown = error instanceof Error && "code" in error ? error.code : undefined;
  if (typeof code !== "string" || !UNREADABLE_CODES.has(code)) throw error;
}

async function hashOf(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

const TURN_START_MARKER: string = "turn-start";

export class Originals {
  private readonly folder: string;
  private readonly root: string;
  private readonly limits: CopyLimits;
  private readonly index: Index;
  private readonly lock = new Lock();
  private readonly turns = new Set<TurnStart>();
  private readonly running = new Set<string>();
  private copiedBytes: number;

  constructor(folder: string, root: string, limits: CopyLimits = LIMITS) {
    this.folder = folder;
    this.root = root;
    this.limits = limits;
    this.index = { files: {}, made: [], ...readJson<Partial<Index>>(this.indexFile, {}) };
    this.copiedBytes = Object.values(this.index.files).reduce(
      (total, state) => total + (state.copy ? state.size : 0),
      0,
    );
  }

  private get indexFile(): string {
    return path.join(this.folder, "index.json");
  }

  among(files: readonly string[]): string[] {
    return files.filter((file) => Object.hasOwn(this.index.files, file));
  }

  accept(files: readonly string[]): Promise<void> {
    return this.lock.run(async () => {
      for (const file of this.among(files)) await this.renew(file, await this.stateOf(file));
      this.save();
    });
  }

  begin(): Promise<DataTurn> {
    return this.lock.run(() => this.startTurn());
  }

  private async startTurn(): Promise<DataTurn> {
    const turn: TurnStart = { since: await this.fileClockNow() };
    const mine = new Set<string>();
    this.turns.add(turn);
    let bare: string[];
    try {
      bare = await this.listNewFiles();
      await this.lookWhenIdle();
      this.save();
    } catch (error) {
      this.turns.delete(turn);
      throw error;
    }
    return {
      uncopied: bare,
      before: (commandId: string): Promise<void> =>
        this.lock.run(async () => {
          await this.lookWhenIdle();
          mine.add(commandId);
          this.running.add(commandId);
        }),
      after: (commandId: string, isOver: boolean, changed: Changed): Promise<void> =>
        this.lock.run(async () => {
          await this.look(changed);
          if (isOver) this.commandOver(mine, commandId);
        }),
      end: (changed: Changed): Promise<void> =>
        this.lock.run(async () => {
          if (mine.size > 0) await this.look(changed);
          for (const commandId of mine) this.commandOver(mine, commandId);
          await this.listNewFiles();
          this.turns.delete(turn);
          this.save();
        }),
    };
  }

  private async fileClockNow(): Promise<number> {
    await mkdir(this.folder, { recursive: true });
    const marker: string = path.join(this.folder, TURN_START_MARKER);
    await writeFile(marker, String(Date.now()));
    return (await stat(marker)).mtimeMs;
  }

  private commandOver(mine: Set<string>, commandId: string): void {
    mine.delete(commandId);
    this.running.delete(commandId);
  }

  private async lookWhenIdle(): Promise<void> {
    if (this.running.size === 0) await this.look(null);
  }

  private async listNewFiles(): Promise<string[]> {
    const oldestTurnStart: number = Math.min(...[...this.turns].map((turn) => turn.since));
    const made = new Set<string>(this.index.made);
    const bare: string[] = [];
    for (const file of await dataFiles(this.root)) {
      if (made.has(file) || Object.hasOwn(this.index.files, file)) continue;
      const now: FileState = await this.stateOf(file);
      if (now.at > oldestTurnStart) made.add(file);
      else if (!(await this.renew(file, now))) bare.push(file);
    }
    this.index.made = [...made];
    return bare;
  }

  private async look(changed: Changed | null): Promise<void> {
    const seen: [string, FileState][] = Object.entries(this.index.files);
    const states: FileState[] = await Promise.all(seen.map(([file]) => this.stateOf(file)));
    let hasMoved = false;
    for (const [i, [file, was]] of seen.entries()) {
      const now: FileState = states[i];
      if (now.size === was.size && now.at === was.at) continue;
      hasMoved = true;
      if (await this.isSameContent(file, was, now)) {
        this.index.files[file] = { ...now, copy: was.copy };
        continue;
      }
      if (changed !== null && was.size !== GONE_SIZE) {
        changed(file, was.copy ? await readFile(this.copyOf(file)) : null);
      }
      await this.renew(file, now);
    }
    if (hasMoved) this.save();
  }

  private async isSameContent(file: string, was: FileState, now: FileState): Promise<boolean> {
    if (!was.copy || was.size !== now.size) return false;
    const [current, kept] = await Promise.all([
      hashOf(path.join(this.root, file)),
      hashOf(this.copyOf(file)),
    ]);
    return current === kept;
  }

  private async renew(file: string, now: FileState): Promise<boolean> {
    const previous: FileState | undefined = this.index.files[file];
    if (previous?.copy) this.copiedBytes -= previous.size;
    const fits: boolean =
      now.size <= this.limits.each && this.copiedBytes + now.size <= this.limits.all;
    const isCopied: boolean = now.size !== GONE_SIZE && fits && (await this.tryCopy(file));
    if (!isCopied) await rm(this.copyOf(file), { force: true });
    if (isCopied) this.copiedBytes += now.size;
    this.index.files[file] = { ...now, copy: isCopied };
    return isCopied || now.size === GONE_SIZE;
  }

  private async tryCopy(file: string): Promise<boolean> {
    await mkdir(this.folder, { recursive: true });
    try {
      await copyFile(path.join(this.root, file), this.copyOf(file), constants.COPYFILE_FICLONE);
      return true;
    } catch (error) {
      rethrowUnlessUnreadable(error);
      return false;
    }
  }

  private copyOf(file: string): string {
    const name: string = createHash("sha256").update(file).digest("hex");
    return path.join(this.folder, name.slice(0, COPY_NAME_LENGTH));
  }

  private async stateOf(file: string): Promise<FileState> {
    try {
      const stats: Stats = await stat(path.join(this.root, file));
      return stats.isFile() ? { size: stats.size, at: stats.mtimeMs, copy: false } : GONE;
    } catch (error) {
      rethrowUnlessUnreadable(error);
      return GONE;
    }
  }

  private save(): void {
    writeJson(this.indexFile, this.index);
  }
}
