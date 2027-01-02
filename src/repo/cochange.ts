import { setBounded } from "./cache.ts";
import { gitOutput } from "./repo.ts";

const MIN_SHARED_FRACTION = 0.5;
const MIN_SHARED_COMMITS = 3;
const MAX_FILES_PER_COMMIT = 30;
const COMMITS_READ = 2000;
const MAX_CACHED_GRAPHS = 8;
const COMMIT_MARK = "\x01";

interface FilePair {
  shared: number;
  union: number;
}

export function isCoupled({ shared, union }: FilePair): boolean {
  return shared >= MIN_SHARED_COMMITS && shared >= MIN_SHARED_FRACTION * union;
}

export class CochangeGraph {
  private readonly commits: Map<string, number[]>;

  constructor(commits: Map<string, number[]>) {
    this.commits = commits;
  }

  pair(first: string, second: string): FilePair {
    const ofFirst = this.commits.get(first) ?? [];
    const ofSecond = this.commits.get(second) ?? [];
    let shared = 0;
    for (let i = 0, j = 0; i < ofFirst.length && j < ofSecond.length; ) {
      if (ofFirst[i] === ofSecond[j]) {
        shared += 1;
        i += 1;
        j += 1;
      } else if (ofFirst[i] < ofSecond[j]) i += 1;
      else j += 1;
    }
    return { shared, union: ofFirst.length + ofSecond.length - shared };
  }

  knownFiles(fileOrFolder: string): string[] {
    if (this.commits.has(fileOrFolder)) return [fileOrFolder];
    return [...this.commits.keys()].filter((file) => file.startsWith(`${fileOrFolder}/`));
  }
}

function filesOfCommit(commit: string, currentNames: Map<string, string>): Set<string> {
  const parts = commit.split("\0");
  const files = new Set<string>();
  const nowNamed = (name: string): string => currentNames.get(name) ?? name;
  for (let i = 0; i < parts.length; ) {
    const status = parts[i].replace(/^\s+/, "");
    if (!/^[A-Z][0-9]*$/.test(status)) {
      i += 1;
    } else if (status[0] === "R" || status[0] === "C") {
      const name = nowNamed(parts[i + 2] ?? "");
      if (status[0] === "R") currentNames.set(parts[i + 1] ?? "", name);
      files.add(name);
      i += 3;
    } else {
      files.add(nowNamed(parts[i + 1] ?? ""));
      i += 2;
    }
  }
  files.delete("");
  return files;
}

function commitsPerFile(log: string): Map<string, number[]> {
  const currentNames = new Map<string, string>();
  const commitsOf = new Map<string, number[]>();
  let commitNumber = 0;
  for (const commit of log.split(COMMIT_MARK).slice(1)) {
    const files = filesOfCommit(commit, currentNames);
    if (files.size > MAX_FILES_PER_COMMIT) continue;
    for (const file of files) {
      const key = file.toLowerCase();
      const numbers = commitsOf.get(key);
      if (numbers === undefined) commitsOf.set(key, [commitNumber]);
      else if (numbers.at(-1) !== commitNumber) numbers.push(commitNumber);
    }
    commitNumber += 1;
  }
  return commitsOf;
}

const graphs = new Map<string, { head: string; graph: CochangeGraph }>();

export async function cochange(cwd: string): Promise<CochangeGraph | null> {
  const head = (await gitOutput(["rev-parse", "--verify", "-q", "HEAD"], cwd))
    ?.toString("utf-8")
    .trim();
  if (!head) return null;
  const cached = graphs.get(cwd);
  if (cached?.head === head) return cached.graph;
  const log = await gitOutput(
    [
      "log",
      "--no-merges",
      "-M",
      "--name-status",
      "--relative",
      "-z",
      `-n${COMMITS_READ}`,
      "--format=%x01",
    ],
    cwd,
  );
  if (log === null) return null;
  const graph = new CochangeGraph(commitsPerFile(log.toString("utf-8")));
  setBounded(graphs, { key: cwd, value: { head, graph } }, MAX_CACHED_GRAPHS);
  return graph;
}
