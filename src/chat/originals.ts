/**
 * The project's data files as they were before an analysis works beside them. Its agent's file tools are refused on them,
 * but a script it runs may still write over one: so each has a copy, made when a turn begins, and what differs once a
 * command is over is said with what it held before. What an analysis made itself (a file that appeared while one worked) is
 * no original. Unlike `repo/shadow.ts` it needs no git and sees what git ignores, which data often is.
 * Kept in `<project>/originals/`: `index.json` and one copy per file.
 */
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { dataFiles } from "../repo/repo.ts";
import { Lock } from "../std/aio.ts";
import { readJson, writeJson } from "../std/compat.ts";

/** A file as it was last seen: `size` -1: it was gone; `copy`: its content is kept. */
interface Seen {
  size: number;
  at: number;
  copy: boolean;
}

interface Index {
  files: Record<string, Seen>;
  /** what analyses made: written over freely */
  made: string[];
}

/** Told of each original a command changed or deleted: what it held before, null when no copy was kept. */
export type Changed = (file: string, before: Buffer | null) => void;

/** One turn of an analysis. */
export interface DataTurn {
  /** the originals that are too large to have a copy, those not said before */
  readonly bare: string[];
  /** Command `id` is about to run: what changed since the last one was the human's doing. */
  before(id: string): Promise<void>;
  /** A command returned; `over`: nothing of it runs any more (one in the background goes on). */
  after(id: string, over: boolean, changed: Changed): Promise<void>;
  end(changed: Changed): Promise<void>;
}

/** The largest file that is copied, and all copies of a project together, in bytes. */
const LIMITS = { each: 256 * 1024 * 1024, all: 2 * 1024 * 1024 * 1024 };
const GONE: Seen = { size: -1, at: 0, copy: false };

async function hashOf(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest("hex");
}

export class Originals {
  private readonly folder: string;
  private readonly root: string;
  private readonly limits: { each: number; all: number };
  private readonly index: Index;
  private readonly lock = new Lock();
  /** when each turn at work began (ms) */
  private readonly turns = new Set<{ since: number }>();
  /** the commands that run now, of every turn */
  private readonly running = new Set<string>();

  /** `folder`: where the copies are kept (ours alone); `root`: the project's folder. */
  constructor(folder: string, root: string, limits = LIMITS) {
    this.folder = folder;
    this.root = root;
    this.limits = limits;
    this.index = { files: {}, made: [], ...readJson<Partial<Index>>(this.file, {}) };
  }

  private get file(): string {
    return path.join(this.folder, "index.json");
  }

  /** Those of `files` (relative, with slashes) that are originals. */
  among(files: readonly string[]): string[] {
    return files.filter((f) => Object.hasOwn(this.index.files, f));
  }

  /** `files` were just put back: that is no command's doing. */
  accept(files: readonly string[]): Promise<void> {
    return this.lock.run(async () => {
      for (const f of this.among(files)) await this.renew(f, await this.stat(f));
      this.save();
    });
  }

  /** A turn begins: every data file has a copy from now on, but the `bare` ones. */
  begin(): Promise<DataTurn> {
    return this.lock.run(async () => {
      const turn = { since: Date.now() };
      const mine = new Set<string>();
      const over = (id: string) => {
        mine.delete(id);
        this.running.delete(id);
      };
      const bare = await this.list();
      if (this.running.size === 0) await this.look(null);
      this.turns.add(turn);
      this.save();
      return {
        bare,
        before: (id) =>
          this.lock.run(async () => {
            if (this.running.size === 0) await this.look(null);
            mine.add(id);
            this.running.add(id);
          }),
        after: (id, ended, changed) =>
          this.lock.run(async () => {
            await this.look(changed);
            if (ended) over(id);
          }),
        end: (changed) =>
          this.lock.run(async () => {
            if (mine.size > 0) await this.look(changed); // stopped, or left in the background
            for (const id of mine) over(id);
            await this.list();
            this.turns.delete(turn);
            this.save();
          }),
      };
    });
  }

  /** New data files enter the index: as made, when they were written since the oldest turn at work began. -> the originals with no copy. */
  private async list(): Promise<string[]> {
    const since = Math.min(...[...this.turns].map((t) => t.since)); // Infinity: none works
    const made = new Set(this.index.made);
    const bare: string[] = [];
    for (const f of await dataFiles(this.root)) {
      if (made.has(f) || Object.hasOwn(this.index.files, f)) continue;
      const now = await this.stat(f);
      if (now.at >= since) made.add(f);
      else if (!(await this.renew(f, now))) bare.push(f);
    }
    this.index.made = [...made];
    return bare;
  }

  /** Every original that is not as it was last seen: `changed` is told (null: it is the human's own change), and it is kept as it is now. */
  private async look(changed: Changed | null): Promise<void> {
    const seen = Object.entries(this.index.files);
    const now = await Promise.all(seen.map(([f]) => this.stat(f)));
    let moved = false;
    for (const [i, [f, was]] of seen.entries()) {
      if (now[i].size === was.size && now[i].at === was.at) continue;
      moved = true;
      if (await this.same(f, was, now[i])) {
        this.index.files[f] = { ...now[i], copy: was.copy };
        continue;
      }
      if (changed !== null && was.size >= 0) {
        changed(f, was.copy ? await readFile(this.copyOf(f)) : null);
      }
      await this.renew(f, now[i]);
    }
    if (moved) this.save();
  }

  /** Whether `f`, written again, still holds what its copy does. */
  private async same(f: string, was: Seen, now: Seen): Promise<boolean> {
    if (!was.copy || was.size !== now.size) return false;
    const [a, b] = await Promise.all([hashOf(path.join(this.root, f)), hashOf(this.copyOf(f))]);
    return a === b;
  }

  /** `f` is kept as it is `now`; false: with no copy. A file that is gone stays known by its name. */
  private async renew(f: string, now: Seen): Promise<boolean> {
    const files = this.index.files;
    const others = Object.entries(files).reduce(
      (n, [g, s]) => n + (g !== f && s.copy ? s.size : 0),
      0,
    );
    const fits = now.size <= this.limits.each && others + now.size <= this.limits.all;
    let copy = false;
    if (now.size >= 0 && fits) {
      try {
        await mkdir(this.folder, { recursive: true });
        // a copy that shares its blocks where the disk can
        await copyFile(path.join(this.root, f), this.copyOf(f), constants.COPYFILE_FICLONE);
        copy = true;
      } catch {
        // a program holds it open, or it is gone by now: known by its size and time only
      }
    }
    if (!copy) await rm(this.copyOf(f), { force: true });
    files[f] = { ...now, copy };
    return copy || now.size < 0;
  }

  private copyOf(f: string): string {
    return path.join(this.folder, createHash("sha256").update(f).digest("hex").slice(0, 32));
  }

  private async stat(f: string): Promise<Seen> {
    try {
      const s = await stat(path.join(this.root, f));
      return s.isFile() ? { size: s.size, at: s.mtimeMs, copy: false } : GONE;
    } catch {
      return GONE;
    }
  }

  private save(): void {
    writeJson(this.file, this.index);
  }
}
