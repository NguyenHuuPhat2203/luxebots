import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { isSystemFailure } from "../std/errors.ts";
import { sha256Hex } from "../std/files.ts";
import { splitId } from "./model.ts";
import type { AboutName } from "./rows.ts";

interface HashedFile {
  readonly mtimeNs: bigint;
  readonly size: bigint;
  readonly sha: string;
}

export type HashOf = (file: string) => string | null;

export class FileHashes {
  private readonly repo: string | null;
  private readonly byFile: Map<string, HashedFile> = new Map();

  constructor(repo: string | null) {
    this.repo = repo;
  }

  hashOf(file: string): string | null {
    if (this.repo === null) return null;
    try {
      const full: string = path.join(this.repo, file);
      const { mtimeNs, size } = statSync(full, { bigint: true });
      const known: HashedFile | undefined = this.byFile.get(file);
      if (known?.mtimeNs === mtimeNs && known.size === size) return known.sha;
      const sha: string = sha256Hex(readFileSync(full));
      this.byFile.set(file, { mtimeNs, size, sha });
      return sha;
    } catch (error) {
      if (isSystemFailure(error)) return null;
      throw error;
    }
  }

  oncePerFile(): HashOf {
    const seen: Map<string, string | null> = new Map();
    return (file: string): string | null => {
      let sha: string | null | undefined = seen.get(file);
      if (sha === undefined) {
        sha = this.hashOf(file);
        seen.set(file, sha);
      }
      return sha;
    };
  }

  staleOf(
    about: readonly AboutName[],
    hashOf: HashOf = (file: string): string | null => this.hashOf(file),
  ): string[] {
    if (this.repo === null) return [];
    const stale: string[] = [];
    for (const { entity, sha } of about) {
      if (sha === null) continue;
      const file: string = splitId(entity).rest;
      const current: string | null = hashOf(file);
      if (current === null) stale.push(`${file} is gone`);
      else if (current !== sha) stale.push(`${file} changed since: check it before relying on it`);
    }
    return stale;
  }
}
