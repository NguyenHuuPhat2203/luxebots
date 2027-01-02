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
import type { CodeFileBody } from "../core/wire.ts";
import { errorText, isSystemFailure } from "../std/errors.ts";
import { isFile, relativeTo, resolveReal } from "../std/files.ts";
import { recycle } from "../std/proc.ts";
import { compareCodePoints } from "../std/text.ts";
import { forgetFileList, ignoredData, listRepoFiles } from "./repo.ts";

const MAX_TEXT_FILE_BYTES: number = 1_000_000;
const MAX_RICH_FILE_BYTES: number = 20_000_000;
const RICH_FILE: RegExp = /\.(ipynb|plotly\.json)$/i;
const LISTING_TTL_MS: number = 2_000;
const MAX_CACHED_LISTINGS: number = 20;
const NAME_WINDOWS_REFUSES: RegExp = /[<>:"|?*]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
const FIRST_PRINTABLE_CODE: number = 32;

interface Listing {
  readonly files: ReadonlySet<string>;
  readonly listedAt: number;
}

export type FileOutcome = { file: string } | { why: string };

const listings: Map<string, Listing> = new Map();

function remember(root: string, listed: readonly string[]): void {
  listings.delete(root);
  listings.set(root, { files: new Set(listed), listedAt: performance.now() });
  const oldest: string | undefined = listings.keys().next().value;
  if (listings.size > MAX_CACHED_LISTINGS && oldest !== undefined) listings.delete(oldest);
}

export async function shownFiles(root: string): Promise<string[]> {
  const [own, data] = await Promise.all([listRepoFiles(root), ignoredData(root)]);
  const listed: string[] =
    data.length === 0 ? own : [...new Set([...own, ...data])].sort(compareCodePoints);
  remember(root, listed);
  return listed;
}

async function isListed(root: string, file: string): Promise<boolean> {
  const recent: Listing | undefined = listings.get(root);
  const isFresh: boolean =
    recent !== undefined && performance.now() - recent.listedAt < LISTING_TTL_MS;
  if (isFresh && recent?.files.has(file)) return true;
  return (await shownFiles(root)).includes(file);
}

const hashOf = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

export async function locate(root: string, file: string): Promise<string | null> {
  if (!(await isListed(root, file))) return null;
  const real: string = resolveReal(path.join(root, file));
  return relativeTo(resolveReal(root), real) !== null && isFile(real) ? real : null;
}

function sourceAt(real: string, file: string): CodeFileBody {
  const limit: number = RICH_FILE.test(file) ? MAX_RICH_FILE_BYTES : MAX_TEXT_FILE_BYTES;
  if (statSync(real).size > limit) {
    return { text: null, why: "This file is too large to show here." };
  }
  const bytes: Buffer = readFileSync(real);
  const text: string = bytes.toString("utf-8");
  const isLosslessText: boolean = !text.includes("\0") && Buffer.from(text).equals(bytes);
  return isLosslessText
    ? { text, hash: hashOf(bytes) }
    : { text: null, why: "This file is not text." };
}

export async function readSource(root: string, file: string): Promise<CodeFileBody | null> {
  const real: string | null = await locate(root, file);
  return real === null ? null : sourceAt(real, file);
}

export interface SourceEdit {
  readonly root: string;
  readonly file: string;
  readonly text: string;
  readonly base: string;
}

export async function saveSource({
  root,
  file,
  text,
  base,
}: SourceEdit): Promise<{ hash: string } | "stale" | "none"> {
  const real: string | null = await locate(root, file);
  if (real === null) return "none";
  const source: CodeFileBody = sourceAt(real, file);
  if (source.text === null) return "none";
  if (source.hash !== base) return "stale";
  const bytes: Buffer = Buffer.from(endedAs(source.text, text));
  writeFileSync(real, bytes);
  forgetFileList(root);
  return { hash: hashOf(bytes) };
}

function hasControlCharacter(name: string): boolean {
  return [...name].some((character) => character.charCodeAt(0) < FIRST_PRINTABLE_CODE);
}

function refusalOfName(name: string): string | null {
  const parts: string[] = name.split("/");
  if (name === "" || name.endsWith("/")) return "Type a name for the file.";
  if (name.startsWith("/") || parts.some((part) => part === "" || part === "." || part === "..")) {
    return "Type where the file is from the project's folder, like src/notes.md.";
  }
  if (parts.some((part) => hasControlCharacter(part) || NAME_WINDOWS_REFUSES.test(part))) {
    return "Windows does not allow this name for a file.";
  }
  return null;
}

function vacantPath(root: string, typed: string): FileOutcome {
  const name: string = typed.trim().replaceAll("\\", "/");
  const refusal: string | null = refusalOfName(name);
  if (refusal !== null) return { why: refusal };
  const target: string = path.join(root, name);
  const file: string | null = relativeTo(resolveReal(root), resolveReal(target));
  if (file === null) return { why: "This folder leads out of the project." };
  if (/^\.git(\/|$)/i.test(file)) return { why: "This folder is git's own." };
  return existsSync(target) ? { why: `There is already a ${file} here.` } : { file };
}

function removeEmptyFolders(deepest: string, outermost: string): void {
  let folder: string = deepest;
  rmdirSync(folder);
  while (path.toNamespacedPath(folder) !== path.toNamespacedPath(outermost)) {
    folder = path.dirname(folder);
    rmdirSync(folder);
  }
}

interface Placement {
  readonly root: string;
  readonly file: string;
  readonly put: (target: string) => void;
  readonly undo: (target: string) => void;
}

async function placeListed({ root, file, put, undo }: Placement): Promise<FileOutcome> {
  const target: string = path.join(root, file);
  const firstMade: string | undefined = mkdirSync(path.dirname(target), { recursive: true });
  const removeMade = (): void => {
    if (firstMade !== undefined) removeEmptyFolders(path.dirname(target), firstMade);
  };
  try {
    put(target);
  } catch (error) {
    removeMade();
    throw error;
  }
  forgetFileList(root);
  if ((await shownFiles(root)).includes(file)) return { file };
  undo(target);
  removeMade();
  return { why: "Git ignores a file of this name, so it would not show here." };
}

function diskRefusal(error: unknown): FileOutcome {
  if (!isSystemFailure(error)) throw error;
  const code: string = error instanceof Error && "code" in error ? String(error.code) : "";
  return {
    why: ["EBUSY", "EPERM", "EACCES"].includes(code)
      ? "Windows did not allow it. The file may be open in another program."
      : errorText(error),
  };
}

export async function makeFile(root: string, typed: string): Promise<FileOutcome> {
  const target: FileOutcome = vacantPath(root, typed);
  if ("why" in target) return target;
  return placeListed({
    root,
    file: target.file,
    put: (made: string) => writeFileSync(made, "", { flag: "wx" }),
    undo: rmSync,
  }).catch(diskRefusal);
}

export async function renameFile(
  root: string,
  file: string,
  typed: string,
): Promise<FileOutcome | null> {
  if ((await locate(root, file)) === null) return null;
  const target: FileOutcome = vacantPath(root, typed);
  if ("why" in target) return target;
  const linkOrFile: string = path.join(root, file);
  return placeListed({
    root,
    file: target.file,
    put: (moved: string) => renameSync(linkOrFile, moved),
    undo: (moved: string) => renameSync(moved, linkOrFile),
  }).catch(diskRefusal);
}

export async function deleteFile(
  root: string,
  file: string,
  bin: (target: string) => Promise<void> = recycle,
): Promise<FileOutcome | null> {
  if ((await locate(root, file)) === null) return null;
  return bin(path.join(root, file)).then(() => {
    forgetFileList(root);
    return { file };
  }, diskRefusal);
}

const linesWithEndings = (text: string): string[] => text.split(/(?<=\n)/);

function commonPrefixLength(old: readonly string[], now: readonly string[], most: number): number {
  let length: number = 0;
  while (length < most && old[length] === now[length]) length++;
  return length;
}

export function endedAs(before: string, typed: string): string {
  const old: string[] = linesWithEndings(before);
  const bare: string[] = old.map((line) => line.replace(/\r\n$/, "\n"));
  const now: string[] = linesWithEndings(typed.replaceAll("\r\n", "\n"));
  const most: number = Math.min(old.length, now.length);
  const top: number = commonPrefixLength(bare, now, most);
  const bottom: number = commonPrefixLength(bare.toReversed(), now.toReversed(), most - top);
  const isMostlyCrlf: boolean =
    (before.split("\r\n").length - 1) * 2 > before.split("\n").length - 1;
  const edited: string = now.slice(top, now.length - bottom).join("");
  return [
    ...old.slice(0, top),
    isMostlyCrlf ? edited.replaceAll("\n", "\r\n") : edited,
    ...old.slice(old.length - bottom),
  ].join("");
}
