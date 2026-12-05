/** What is left to do in the repo when a feature ends or starts over: its kept undo files go, and a deployed one leaves its record. */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Role } from "../core/domain.ts";
import { projectDir } from "../core/home.ts";
import { errorText, isOSError, relativeTo, resolveReal } from "../std/compat.ts";
import { PATH, record } from "./record.ts";
import { FEATURE_ID } from "./ship.ts";
import type { Feature, Limits } from "./state.ts";

export class Finish {
  private readonly repos: Partial<Record<Role, string>>;
  private readonly limits: Limits;
  /** a company server: the repo is not on this disk, so no record is written */
  private readonly remote: boolean;
  private readonly notify: (feature_id: string, text: string) => Promise<void>;

  constructor(opts: {
    repos: Partial<Record<Role, string>>;
    limits: Limits;
    remote: boolean;
    notify: (feature_id: string, text: string) => Promise<void>;
  }) {
    this.repos = opts.repos;
    this.limits = opts.limits;
    this.remote = opts.remote;
    this.notify = opts.notify;
  }

  /**
   * The files a feature's tasks kept for an undo: none is coming once it is deployed, or when
   * it starts over.
   */
  dropUndo(feature_id: string): void {
    for (const root of new Set(Object.values(this.repos))) {
      rmSync(path.join(projectDir(root), "undo", feature_id), { recursive: true, force: true });
    }
  }

  /** A deployed feature leaves its record in `targetRepo` (default: the tech lead's repo; see `record`). */
  async writeRecord(f: Readonly<Feature>, targetRepo?: string): Promise<void> {
    const repo = targetRepo ?? this.repos[Role.TECH_LEAD];
    if (repo === undefined || this.remote) return;
    if (!FEATURE_ID.test(f.id)) return;
    const rel = PATH.replace("{id}", f.id);
    const full = path.join(repo, rel);
    if (relativeTo(resolveReal(repo), resolveReal(full)) === null) return;
    try {
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, record(f, this.limits), "utf-8");
    } catch (e) {
      if (!isOSError(e)) throw e;
      await this.notify(f.id, `record not written: ${errorText(e)}`);
      return;
    }
    await this.notify(f.id, `record written: ${rel}`);
  }
}
