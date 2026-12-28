/**
 * The files of a repo as the Files pane shows and saves them: the ones `repo.ts` lists (git's, not
 * ignored, and the tables and notebooks git ignores) and no other, so neither a path that leaves the
 * repo nor another file git ignores (`.env`, a dependency) is read or written. A save names the content it was made from: a file somebody
 * changed since is not written over.
 */
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isFile, relativeTo, resolveReal } from "../std/compat.ts";
import { CsvReader, separatorOf } from "../std/csv.ts";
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

/** Some rows of a table, and how many it has. */
export interface Table {
  columns: string[];
  rows: string[][];
  total: number;
}

/**
 * `count` rows of the CSV or TSV file `file` from row `from` on (0 is the first under the columns' names); a string
 * says why it is no table; null: it is no file of the repo. Of any size: it is read through, never held whole.
 * ponytail: every page reads the file from its start (a second or so for 100 MB); keep offsets if that is felt.
 */
export async function readTable(
  root: string,
  file: string,
  from: number,
  count: number,
): Promise<Table | string | null> {
  const at = /\.(csv|tsv)$/i.test(file) ? await locate(root, file) : null;
  if (at === null) return null;
  let columns: string[] | null = null;
  const rows: string[][] = [];
  let total = 0;
  let reader: CsvReader | null = null;
  for await (const chunk of createReadStream(at, { encoding: "utf-8", highWaterMark: 1 << 20 })) {
    let text = chunk as string;
    if (reader === null) {
      if (text.includes("\0")) return "This file is not UTF-8 text.";
      if (text.startsWith("\uFEFF")) text = text.slice(1);
      reader = new CsvReader(separatorOf(text), (row) => {
        if (columns === null) columns = row;
        else {
          if (total >= from && total < from + count) rows.push(row);
          total++;
        }
      });
    }
    reader.push(text);
  }
  reader?.finish();
  return columns === null ? "This file is empty." : { columns, rows, total };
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
