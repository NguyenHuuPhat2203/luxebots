import type { ChangeDiffBody, GitBody, GitCommit, GitCommitBody, GitRef } from "../core/wire.ts";
import { gitOutput, isSafeRef } from "./repo.ts";
import { gitWrite, porcelainStatus } from "./worktree.ts";

const MAX_LISTED_FILES: number = 500;
const MAX_DIFF_LINES: number = 2000;
const DIFF_DIFFERS_EXIT: number = 1;
const FIRST_PARENT_DIFF_ARGS: readonly string[] = [
  "-1",
  "-m",
  "--first-parent",
  "--format=",
  "-M",
  "--no-ext-diff",
  "--no-textconv",
];
const PLAIN_DIFF_ARGS: readonly string[] = ["--no-color", "--no-ext-diff", "--no-textconv"];
const COMMIT_FORMAT: string = "%x01%H%x00%P%x00%an%x00%at%x00%s";
const AHEAD: RegExp = /ahead (\d+)/;
const BEHIND: RegExp = /behind (\d+)/;
const UPSTREAM_GONE: string = "gone";
const REF_FIELDS: readonly string[] = [
  "%(refname)",
  "%(objecttype)",
  "%(objectname)",
  "%(*objecttype)",
  "%(*objectname)",
  "%(creatordate:unix)",
  "%(upstream:short)",
  "%(upstream:track,nobracket)",
  "%(worktreepath)",
  "%(symref)",
];
const REF_KINDS: Readonly<Record<string, GitRef["kind"]>> = {
  heads: "branch",
  remotes: "remote",
  tags: "tag",
};
const FILE_STATUSES: Readonly<Record<string, CommitFile["status"]>> = {
  A: "added",
  D: "deleted",
  R: "renamed",
};

type CommitFile = GitCommitBody["files"][number];
type UncommittedFile = NonNullable<GitBody["git"]>["left"][number];
type FolderRef = GitRef & { folder: string };

export const isId = (id: string): boolean => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(id);

export const isRef = (ref: string): boolean =>
  /^refs\/(heads|remotes|tags)\/./.test(ref) && isSafeRef(ref);

function countIn(track: string, pattern: RegExp): number {
  return Number(pattern.exec(track)?.[1] ?? 0);
}

function upstreamOf(follows: string, track: string): Pick<GitRef, "follows"> {
  if (follows === "" || track === UPSTREAM_GONE) return {};
  return {
    follows: { name: follows, ahead: countIn(track, AHEAD), behind: countIn(track, BEHIND) },
  };
}

function refOfLine(line: string): FolderRef | null {
  const fields: string[] = line.split("\0");
  if (fields.length !== REF_FIELDS.length) return null;
  const [ref, type, id, peeledType, peeled, createdAt, follows, track, folder, symref] = fields;
  if (symref !== "" || (type !== "commit" && peeledType !== "commit")) return null;
  const [, area = "", name] = /^refs\/(heads|remotes|tags)\/(.+)$/.exec(ref) ?? [];
  if (name === undefined) return null;
  const kind: GitRef["kind"] = REF_KINDS[area];
  return {
    ref,
    name,
    kind,
    id: type === "commit" ? id : peeled,
    committedAt: Number(createdAt),
    ...upstreamOf(follows, track),
    folder,
  };
}

export async function listRefs(repo: string): Promise<FolderRef[]> {
  const output: Buffer | null = await gitOutput(
    [
      "for-each-ref",
      "--sort=-creatordate",
      `--format=${REF_FIELDS.join("%00")}`,
      "refs/heads",
      "refs/remotes",
      "refs/tags",
    ],
    repo,
  );
  return (output?.toString("utf-8") ?? "").split("\n").flatMap((line) => refOfLine(line) ?? []);
}

function commitOfChunk(chunk: string): GitCommit {
  const [id, parents, author, createdAt, subject] = chunk.split("\0");
  return {
    id,
    parents: parents.split(" ").filter(Boolean),
    subject: subject.replace(/\n$/, ""),
    author,
    committedAt: Number(createdAt),
  };
}

export async function listCommits(
  repo: string,
  options: { ref: string | null; head: boolean; limit: number },
): Promise<{ commits: GitCommit[]; more: boolean }> {
  const from: string[] =
    options.ref !== null
      ? [options.ref]
      : ["--branches", "--remotes", "--tags", ...(options.head ? ["HEAD"] : [])];
  const output: Buffer | null = await gitOutput(
    [
      "log",
      "--date-order",
      "--no-show-signature",
      `-n${options.limit + 1}`,
      `--format=${COMMIT_FORMAT}`,
      ...from,
      "--",
    ],
    repo,
  );
  const commits: GitCommit[] = (output?.toString("utf-8") ?? "")
    .split("\x01")
    .slice(1)
    .map(commitOfChunk);
  return { commits: commits.slice(0, options.limit), more: commits.length > options.limit };
}

function fileOfRawEntry(letter: string, names: readonly string[]): CommitFile {
  const [was = "", renamedTo] = names;
  const file: string = renamedTo ?? was;
  return {
    file,
    ...(letter === "R" ? { was } : {}),
    status: FILE_STATUSES[letter] ?? "changed",
    added: 0,
    removed: 0,
    binary: false,
  };
}

function countLines(file: CommitFile, added: string, removed: string): void {
  if (added === "-") file.binary = true;
  else Object.assign(file, { added: Number(added), removed: Number(removed) });
}

export function parseCommitFiles(output: string): CommitFile[] {
  const parts: string[] = output.replace(/^\n/, "").split("\0");
  const files: Map<string, CommitFile> = new Map();
  let index: number = 0;
  while (index < parts.length) {
    const part: string = parts[index++];
    const raw: RegExpExecArray | null = /^\n*:\d+ \d+ \S+ \S+ ([A-Z])/.exec(part);
    if (raw) {
      const nameCount: number = raw[1] === "R" || raw[1] === "C" ? 2 : 1;
      const entry: CommitFile = fileOfRawEntry(raw[1], parts.slice(index, index + nameCount));
      files.set(entry.file, entry);
      index += nameCount;
      continue;
    }
    const counts: RegExpExecArray | null = /^\n*(\d+|-)\t(\d+|-)\t(.*)$/s.exec(part);
    if (!counts) continue;
    const [, added, removed, name] = counts;
    const counted: string = name === "" ? parts[index + 1] : name;
    if (name === "") index += 2;
    const file: CommitFile | undefined = files.get(counted);
    if (file) countLines(file, added, removed);
  }
  return [...files.values()];
}

export async function readCommit(repo: string, id: string): Promise<GitCommitBody | null> {
  if (!isId(id)) return null;
  const [message, changed] = await Promise.all([
    gitOutput(
      ["log", "-1", "--no-show-signature", `--format=${COMMIT_FORMAT}%x00%ae%x00%b`, id, "--"],
      repo,
    ),
    gitOutput(["log", ...FIRST_PARENT_DIFF_ARGS, "--raw", "--numstat", "-z", id, "--"], repo),
  ]);
  if (message === null || changed === null) return null;
  const chunk: string = message.toString("utf-8").slice(1);
  const [email, ...body] = chunk.split("\0").slice(5);
  const files: CommitFile[] = parseCommitFiles(changed.toString("utf-8"));
  return {
    ...commitOfChunk(chunk),
    email,
    body: body.join("\0").trim(),
    files: files.slice(0, MAX_LISTED_FILES),
    total: files.length,
  };
}

function statusOfLetters(letters: string): UncommittedFile["status"] {
  if (/[?A]/.test(letters)) return "added";
  return letters.includes("D") ? "deleted" : "changed";
}

async function statusFiles(repo: string, paths: readonly string[]): Promise<UncommittedFile[]> {
  const entries: string[] | null = await porcelainStatus(repo, ["--untracked-files=all", ...paths]);
  return (entries ?? []).map((entry) => ({
    file: entry.slice(3),
    status: statusOfLetters(entry.slice(0, 2)),
  }));
}

export function uncommittedFiles(repo: string): Promise<UncommittedFile[]> {
  return statusFiles(repo, []);
}

export async function uncommittedDiff(repo: string, file: string): Promise<ChangeDiffBody | null> {
  const found: UncommittedFile | undefined = (await statusFiles(repo, ["--", file])).find(
    (entry) => entry.file === file,
  );
  if (found === undefined) return null;
  const text: string | null =
    found.status === "added"
      ? await gitWrite(repo, ["diff", ...PLAIN_DIFF_ARGS, "--no-index", "--", "/dev/null", file], {
          okExitCodes: [0, DIFF_DIFFERS_EXIT],
        })
      : ((
          await gitOutput(
            ["--literal-pathspecs", "diff", ...PLAIN_DIFF_ARGS, "HEAD", "--", file],
            repo,
          )
        )?.toString("utf-8") ?? null);
  return text === null ? null : diffBody(file, text);
}

function diffBody(file: string, text: string): ChangeDiffBody {
  const firstHunk: number = text.search(/^@@ /m);
  const lines: string[] = firstHunk < 0 ? [] : text.slice(firstHunk).trimEnd().split(/\r?\n/);
  return {
    file,
    diff: lines.slice(0, MAX_DIFF_LINES).join("\n"),
    endings: "",
    binary: firstHunk < 0 && /^Binary files /m.test(text),
    truncated: lines.length > MAX_DIFF_LINES,
  };
}

async function listedCommitFile(
  repo: string,
  id: string,
  file: string,
): Promise<CommitFile | undefined> {
  if (!isId(id)) return undefined;
  const changed: Buffer | null = await gitOutput(
    ["log", ...FIRST_PARENT_DIFF_ARGS, "--raw", "-z", id, "--"],
    repo,
  );
  return parseCommitFiles(changed?.toString("utf-8") ?? "")
    .slice(0, MAX_LISTED_FILES)
    .find((entry) => entry.file === file);
}

export async function commitDiff(
  repo: string,
  id: string,
  file: string,
): Promise<ChangeDiffBody | null> {
  const found: CommitFile | undefined = await listedCommitFile(repo, id, file);
  if (found === undefined) return null;
  const names: string[] = found.was === undefined ? [file] : [found.was, file];
  const output: Buffer | null = await gitOutput(
    [
      "--literal-pathspecs",
      "log",
      ...FIRST_PARENT_DIFF_ARGS,
      "-p",
      "--no-color",
      id,
      "--",
      ...names,
    ],
    repo,
  );
  return output === null ? null : diffBody(file, output.toString("utf-8"));
}
