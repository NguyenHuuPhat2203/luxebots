/**
 * The files of a repo as the Files pane shows and saves them: the ones `repo.ts` lists (git's, not
 * ignored, and the tables, notebooks, PDFs and pictures git ignores) and no other, so neither a path that leaves the
 * repo nor another file git ignores (`.env`, a dependency) is read or written. A save names the content it was made from: a file somebody
 * changed since is not written over. A file is made, renamed and deleted under the same limits: it is never made or moved where
 * it would not be listed.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { errorText, isFile, isOSError, relativeTo, resolveReal } from "../std/compat.ts";
import { recycle } from "../std/proc.ts";
import { files, ignoredData } from "./repo.ts";

/** The largest file that is shown as text, in bytes; a notebook and a chart carry their pictures and values. */
const LARGEST = 1_000_000;
const LARGEST_RICH = 20_000_000;
const RICH = /\.(ipynb|plotly\.json)$/i;

/** The paths of the repo at `root` that can be shown, sorted. */
export async function shown(root: string): Promise<string[]> {
  const [own, data] = await Promise.all([files(root), ignoredData(root)]);
  return data.length === 0 ? own : [...new Set([...own, ...data])].sort();
}

/** A file's text and the hash a save of it names; `text` null: it is not shown, `why` says it. */
export type Source = { text: string; hash: string; why?: undefined } | { text: null; why: string };

const hashOf = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** Where `file` of the repo at `root` is on the disk; null: it is no file of it. A link that leads out of the repo is none. */
export async function locate(root: string, file: string): Promise<string | null> {
  if (!(await shown(root)).includes(file)) return null;
  const at = resolveReal(path.join(root, file));
  return relativeTo(resolveReal(root), at) !== null && isFile(at) ? at : null;
}

/** `file` of the repo at `root`; null: it is no file of it. */
export async function readSource(root: string, file: string): Promise<Source | null> {
  const at = await locate(root, file);
  if (at === null) return null;
  if (statSync(at).size > (RICH.test(file) ? LARGEST_RICH : LARGEST))
    return { text: null, why: "This file is too large to show here." };
  const bytes = readFileSync(at);
  const text = bytes.toString("utf-8");
  // bytes that are not UTF-8 would come back changed from a save
  return text.includes("\0") || !Buffer.from(text).equals(bytes)
    ? { text: null, why: "This file is not text." }
    : { text, hash: hashOf(bytes) };
}

/**
 * `text` written to `file`, when it still holds what `base` is the hash of -> its new hash;
 * "stale": it holds something else by now, and stays as it is; "none": it is no text file of the repo.
 */
export async function saveSource(
  root: string,
  file: string,
  text: string,
  base: string,
): Promise<{ hash: string } | "stale" | "none"> {
  const was = await readSource(root, file);
  const at = await locate(root, file);
  if (at === null || was === null || was.text === null) return "none";
  if (was.hash !== base) return "stale";
  const bytes = Buffer.from(endedAs(was.text, text));
  writeFileSync(at, bytes);
  return { hash: hashOf(bytes) };
}

/** What became of a file: its path now, or why it stays as it was. */
export type Moved = { file: string } | { why: string };

/** What no file is called on Windows: these characters, a dot or a space at the end, the name of a device. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: Windows refuses them in a name
const BAD_NAME = /[\x00-\x1f<>:"|?*]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** The path `typed` of the repo at `root` for a file that is not there yet, its folders written as they are on the disk. */
function vacant(root: string, typed: string): Moved {
  const name = typed.trim().replaceAll("\\", "/");
  const parts = name.split("/");
  if (name === "" || name.endsWith("/")) return { why: "Type a name for the file." };
  if (name.startsWith("/") || parts.some((p) => p === "" || p === "." || p === ".."))
    return { why: "Type where the file is from the project's folder, like src/notes.md." };
  if (parts.some((p) => BAD_NAME.test(p)))
    return { why: "Windows does not allow this name for a file." };
  const at = path.join(root, name);
  const file = relativeTo(resolveReal(root), resolveReal(at));
  if (file === null) return { why: "This folder leads out of the project." };
  if (/^\.git(\/|$)/i.test(file)) return { why: "This folder is git's own." };
  return existsSync(at) ? { why: `There is already a ${file} here.` } : { file };
}

/** Does `put` with the folder of `file` there; undone by `back` when the file would then not be listed. */
async function placed(
  root: string,
  file: string,
  put: (at: string) => void,
  back: (at: string) => void,
): Promise<Moved> {
  const at = path.join(root, file);
  const made = mkdirSync(path.dirname(at), { recursive: true }); // the first folder that was not there
  const clear = () => {
    for (let dir = path.dirname(at); made !== undefined; dir = path.dirname(dir)) {
      rmdirSync(dir); // only an empty one goes
      if (path.toNamespacedPath(dir) === path.toNamespacedPath(made)) return;
    }
  };
  try {
    put(at);
  } catch (e) {
    clear();
    throw e;
  }
  if ((await shown(root)).includes(file)) return { file };
  back(at);
  clear();
  return { why: "Git ignores a file of this name, so it would not show here." };
}

/** An error of the disk as the reason a file stays as it was. */
const said = (e: unknown): Moved => {
  if (!isOSError(e)) throw e;
  const { code } = e as NodeJS.ErrnoException;
  return {
    why:
      code === "EBUSY" || code === "EPERM" || code === "EACCES"
        ? "Windows did not allow it. The file may be open in another program."
        : errorText(e),
  };
};

/** An empty file `typed` in the repo at `root`, with the folders it names. */
export async function makeFile(root: string, typed: string): Promise<Moved> {
  const to = vacant(root, typed);
  if ("why" in to) return to;
  return placed(root, to.file, (at) => writeFileSync(at, "", { flag: "wx" }), rmSync).catch(said);
}

/** `file` of the repo at `root` as `typed`, a name with its folder; null: it is no file of the repo. */
export async function renameFile(root: string, file: string, typed: string): Promise<Moved | null> {
  if ((await locate(root, file)) === null) return null;
  const to = vacant(root, typed);
  if ("why" in to) return to;
  const from = path.join(root, file); // a link itself, not what it leads to
  return placed(
    root,
    to.file,
    (at) => renameSync(from, at),
    (at) => renameSync(at, from),
  ).catch(said);
}

/** `file` of the repo at `root` put into the Recycle Bin (`bin`, a test's own); null: it is no file of the repo. */
export async function deleteFile(root: string, file: string, bin = recycle): Promise<Moved | null> {
  if ((await locate(root, file)) === null) return null;
  return bin(path.join(root, file)).then(() => ({ file }), said);
}

/**
 * `text` (a browser's field: every line ends in LF) with the line endings of `was`: the lines
 * above and below the edit keep their own, those between take the file's usual one.
 */
export function endedAs(was: string, text: string): string {
  const split = (s: string) => s.split(/(?<=\n)/);
  const old = split(was);
  const bare = old.map((l) => l.replace(/\r\n$/, "\n"));
  const now = split(text.replaceAll("\r\n", "\n"));
  const most = Math.min(old.length, now.length);
  let top = 0;
  while (top < most && bare[top] === now[top]) top++;
  let end = 0;
  while (end < most - top && bare[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  const crlf = (was.split("\r\n").length - 1) * 2 > was.split("\n").length - 1; // most lines end so
  const mid = now.slice(top, now.length - end).join("");
  return [
    ...old.slice(0, top),
    crlf ? mid.replaceAll("\n", "\r\n") : mid,
    ...old.slice(old.length - end),
  ].join("");
}
