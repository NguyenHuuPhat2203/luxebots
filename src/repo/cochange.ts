/**
 * Which files of a repo change together, read from its git history (co-change): two files are
 * coupled when at least `SHARED` commits changed both and those are at least `WEIGHT` of the
 * commits that changed either (Jaccard). A commit that touched more than `WIDE` files (a move, a
 * reformat, a vendored update) says nothing about two of them and is left out; a renamed file
 * keeps its history under its newest name. The last `DEPTH` commits are read, once per HEAD.
 * Only git's log is read: nothing in the repo or its git state is written.
 */
import { git } from "./repo.ts";

/** The share of their commits two files must have in common to be coupled. */
export const WEIGHT = 0.5;
/** The fewest commits two files must share to be coupled: fewer is chance. */
export const SHARED = 3;
const WIDE = 30;
const DEPTH = 2000;

/** How often two files changed together: the commits they share, and the commits that changed either. */
export interface Pair {
  shared: number;
  union: number;
}

export const coupled = (p: Pair): boolean => p.shared >= SHARED && p.shared >= WEIGHT * p.union;

/** The history as commits per file. Files are repo-relative, forward slashes, lower case. */
export class Graph {
  /** file -> the commits that changed it, numbered newest first, in increasing order */
  private readonly commits: Map<string, number[]>;

  constructor(commits: Map<string, number[]>) {
    this.commits = commits;
  }

  /** How often `a` and `b` changed together. */
  pair(a: string, b: string): Pair {
    const x = this.commits.get(a) ?? [];
    const y = this.commits.get(b) ?? [];
    let shared = 0;
    for (let i = 0, j = 0; i < x.length && j < y.length; ) {
      if (x[i] === y[j]) {
        shared += 1;
        i += 1;
        j += 1;
      } else if (x[i] < y[j]) i += 1;
      else j += 1;
    }
    return { shared, union: x.length + y.length - shared };
  }

  /** `p` when the history knows it as a file, else the files it knows under `p` as a folder. */
  files(p: string): string[] {
    if (this.commits.has(p)) return [p];
    return [...this.commits.keys()].filter((f) => f.startsWith(`${p}/`));
  }
}

/**
 * `git log --name-status -z` (newest first, each commit opened by \x01) -> file -> its commits.
 * A rename (`R<score>`) files the older name's commits under the newer one.
 */
export function parse(log: string): Map<string, number[]> {
  const newest = new Map<string, string>(); // an old name -> the name the file has now
  const named = (p: string): string => newest.get(p) ?? p;
  const out = new Map<string, number[]>();
  let n = 0;
  for (const chunk of log.split("\x01").slice(1)) {
    const parts = chunk.split("\0");
    const files = new Set<string>();
    for (let i = 0; i < parts.length; ) {
      const status = parts[i].replace(/^\s+/, "");
      if (!/^[A-Z][0-9]*$/.test(status)) {
        i += 1;
        continue;
      }
      if (status[0] === "R" || status[0] === "C") {
        const name = named(parts[i + 2] ?? "");
        if (status[0] === "R") newest.set(parts[i + 1] ?? "", name);
        files.add(name);
        i += 3;
      } else {
        files.add(named(parts[i + 1] ?? ""));
        i += 2;
      }
    }
    files.delete("");
    if (files.size > WIDE) continue;
    for (const f of files) {
      const key = f.toLowerCase();
      const at = out.get(key);
      if (at === undefined) out.set(key, [n]);
      else if (at.at(-1) !== n) at.push(n);
    }
    n += 1;
  }
  return out;
}

const graphs = new Map<string, { head: string; graph: Graph }>();

/** The co-change graph of the repo `cwd` is in, at its HEAD (paths relative to `cwd`); null outside git or before a first commit. */
export async function cochange(cwd: string): Promise<Graph | null> {
  const head = (await git(["rev-parse", "--verify", "-q", "HEAD"], cwd))?.toString("utf-8").trim();
  if (!head) return null;
  const hit = graphs.get(cwd);
  if (hit?.head === head) return hit.graph;
  const log = await git(
    [
      "log",
      "--no-merges",
      "-M",
      "--name-status",
      "--relative",
      "-z",
      `-n${DEPTH}`,
      "--format=%x01",
    ],
    cwd,
  );
  if (log === null) return null;
  const graph = new Graph(parse(log.toString("utf-8")));
  graphs.set(cwd, { head, graph });
  return graph;
}
