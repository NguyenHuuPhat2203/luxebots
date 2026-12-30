/**
 * What the Git pane shows of a repo: its branches and tags, its newest commits, one commit with
 * its files, and one of those as a diff. Everything is read, with the hardened flags of
 * `worktree.ts` (no hook, no fsmonitor, no diff program of the repo's own), and nothing is written.
 */
import type { ChangeDiffBody, GitBody, GitCommit, GitCommitBody, GitRef } from "../core/wire.ts";
import { safeRef } from "./repo.ts";
import { gitWrite, headOf, query } from "./worktree.ts";

/** Files of one commit that are listed, and lines of one file's diff. */
const MAX_FILES = 500;
const MAX_LINES = 2000;

/** How a commit's own change is asked for: against its first parent, whole for a first commit. */
const FIRST_PARENT_DIFF_ARGS = [
  "-1",
  "-m",
  "--first-parent",
  "--format=",
  "-M",
  "--no-ext-diff",
  "--no-textconv",
];

/** A commit id as this API takes one: whole, so it is neither an option nor an expression. */
export const isId = (id: string): boolean => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(id);

/** The full name of a branch or a tag. */
export const isRef = (ref: string): boolean =>
  /^refs\/(heads|remotes|tags)\/./.test(ref) && safeRef(ref);

const KINDS = { heads: "branch", remotes: "remote", tags: "tag" } as const;

/** The repo's branches and tags, those with the newest commit first; a tag of something else than a commit is left out. */
export async function listRefs(repo: string): Promise<(GitRef & { folder: string })[]> {
  const fields = [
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
  const out = await query(
    [
      "for-each-ref",
      "--sort=-creatordate",
      `--format=${fields.join("%00")}`,
      "refs/heads",
      "refs/remotes",
      "refs/tags",
    ],
    repo,
  );
  const found: (GitRef & { folder: string })[] = [];
  for (const line of (out?.toString("utf-8") ?? "").split("\n")) {
    const [ref, type, id, peeledType, peeled, at, follows, track, folder, symref] =
      line.split("\0");
    if (!symref && symref !== "") continue; // no whole line
    if (symref !== "" || (type !== "commit" && peeledType !== "commit")) continue;
    const [, area, name] = /^refs\/(heads|remotes|tags)\/(.+)$/.exec(ref) ?? [];
    if (name === undefined) continue;
    const count = (what: string) => Number(new RegExp(`${what} (\\d+)`).exec(track)?.[1] ?? 0);
    found.push({
      ref,
      name,
      kind: KINDS[area as keyof typeof KINDS],
      id: type === "commit" ? id : peeled,
      at: Number(at),
      // "gone": the remote branch it followed was deleted there
      ...(follows !== "" && track !== "gone"
        ? { follows: { name: follows, ahead: count("ahead"), behind: count("behind") } }
        : {}),
      folder,
    });
  }
  return found;
}

const FORMAT = "%x01%H%x00%P%x00%an%x00%at%x00%s";

function commitOf(chunk: string): GitCommit {
  const [id, parents, author, at, subject] = chunk.split("\0");
  return {
    id,
    parents: parents.split(" ").filter(Boolean),
    subject: subject.replace(/\n$/, ""),
    author,
    at: Number(at),
  };
}

/** The newest `limit` commits of `ref`, or of every branch, tag and what is checked out (stashes are not in it); children before parents. */
export async function listCommits(
  repo: string,
  opts: { ref: string | null; head: boolean; limit: number },
): Promise<{ commits: GitCommit[]; more: boolean }> {
  const from =
    opts.ref !== null
      ? [opts.ref]
      : ["--branches", "--remotes", "--tags", ...(opts.head ? ["HEAD"] : [])];
  const out = await query(
    [
      "log",
      "--date-order",
      "--no-show-signature",
      `-n${opts.limit + 1}`,
      `--format=${FORMAT}`,
      ...from,
      "--",
    ],
    repo,
  );
  const all = (out?.toString("utf-8") ?? "").split("\x01").slice(1).map(commitOf);
  return { commits: all.slice(0, opts.limit), more: all.length > opts.limit };
}

const STATUS = { A: "added", D: "deleted", R: "renamed" } as const;

/** `git log --raw --numstat -z` of one commit -> its files. A rename has two names in both parts. */
export function parseCommitFiles(out: string): GitCommitBody["files"] {
  const parts = out.replace(/^\n/, "").split("\0");
  const files = new Map<string, GitCommitBody["files"][number]>();
  for (let i = 0; i < parts.length; i++) {
    const raw = /^\n*:\d+ \d+ \S+ \S+ ([A-Z])/.exec(parts[i]);
    if (raw) {
      const moved = raw[1] === "R" || raw[1] === "C";
      const was = parts[++i];
      const file = moved ? parts[++i] : was;
      const status = STATUS[raw[1] as keyof typeof STATUS] ?? "changed";
      files.set(file, {
        file,
        ...(raw[1] === "R" ? { was } : {}),
        status,
        added: 0,
        removed: 0,
        binary: false,
      });
      continue;
    }
    const num = /^\n*(\d+|-)\t(\d+|-)\t(.*)$/s.exec(parts[i]);
    if (!num) continue;
    if (num[3] === "") i += 2; // the old name, then the new one
    const f = files.get(num[3] === "" ? parts[i] : num[3]);
    if (!f) continue;
    if (num[1] === "-") f.binary = true;
    else Object.assign(f, { added: Number(num[1]), removed: Number(num[2]) });
  }
  return [...files.values()];
}

/** The commit `id` with its files; null: the repo has none of that id. */
export async function readCommit(repo: string, id: string): Promise<GitCommitBody | null> {
  if (!isId(id)) return null;
  const [said, changed] = await Promise.all([
    query(["log", "-1", "--no-show-signature", `--format=${FORMAT}%x00%ae%x00%b`, id, "--"], repo),
    query(["log", ...FIRST_PARENT_DIFF_ARGS, "--raw", "--numstat", "-z", id, "--"], repo),
  ]);
  if (said === null || changed === null) return null;
  const text = said.toString("utf-8").slice(1);
  const [email, ...body] = text.split("\0").slice(5);
  const files = parseCommitFiles(changed.toString("utf-8"));
  return {
    ...commitOf(text),
    email,
    body: body.join("\0").trim(),
    files: files.slice(0, MAX_FILES),
    total: files.length,
  };
}

type Left = NonNullable<GitBody["git"]>["left"];

/** The files of the folder `repo` that differ from its last commit, new ones too (not the ignored ones). */
export async function uncommittedFiles(repo: string): Promise<Left> {
  const out = await query(
    ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"],
    repo,
  );
  return (out?.toString("utf-8") ?? "")
    .split("\0")
    .filter(Boolean)
    .map((l) => {
      const at = l.slice(0, 2);
      const status = /[?A]/.test(at) ? "added" : at.includes("D") ? "deleted" : "changed";
      return { file: l.slice(3), status };
    });
}

/** What is not committed in `file`, as unified diff text; null: nothing is. */
export async function uncommittedDiff(repo: string, file: string): Promise<ChangeDiffBody | null> {
  const f = (await uncommittedFiles(repo)).find((x) => x.file === file);
  if (f === undefined) return null;
  const how = ["--no-color", "--no-ext-diff", "--no-textconv"];
  const known = f.status !== "added" && (await headOf(repo)) !== null;
  // a new file has nothing to be compared with: 1 is git's word for "they differ"
  const text = known
    ? await query(["--literal-pathspecs", "diff", ...how, "HEAD", "--", file], repo)
    : await gitWrite(repo, ["diff", ...how, "--no-index", "--", "/dev/null", file], {
        codes: [0, 1],
      });
  return text === null ? null : diffBody(file, text.toString());
}

/** git's output for one file as the page takes it: from the first hunk on, since git's own head (names, modes) is what the pane says already. */
function diffBody(file: string, text: string): ChangeDiffBody {
  const at = text.search(/^@@ /m);
  const lines = at < 0 ? [] : text.slice(at).trimEnd().split(/\r?\n/);
  return {
    file,
    diff: lines.slice(0, MAX_LINES).join("\n"),
    endings: "",
    binary: at < 0 && /^Binary files /m.test(text),
    truncated: lines.length > MAX_LINES,
  };
}

/** What the commit `id` did to `file`, as unified diff text; null: it is none of its files. */
export async function commitDiff(
  repo: string,
  id: string,
  file: string,
): Promise<ChangeDiffBody | null> {
  const f = (await readCommit(repo, id))?.files.find((x) => x.file === file);
  if (f === undefined) return null;
  const names = f.was === undefined ? [file] : [f.was, file];
  const out = await query(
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
  return out === null ? null : diffBody(file, out.toString("utf-8"));
}
