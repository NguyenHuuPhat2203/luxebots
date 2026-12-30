import { createHash, randomBytes } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { errorText, InvalidValueError } from "./errors.ts";

export function isFile(location: string): boolean {
  try {
    return statSync(location).isFile();
  } catch {
    return false;
  }
}

export function isDir(location: string): boolean {
  try {
    return statSync(location).isDirectory();
  } catch {
    return false;
  }
}

function executableNames(command: string): string[] {
  if (process.platform !== "win32") return [command];
  const extensions = (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter((extension) => extension !== "");
  const hasExtension = extensions.some((extension) =>
    command.toLowerCase().endsWith(extension.toLowerCase()),
  );
  return hasExtension ? [command] : extensions.map((extension) => command + extension);
}

export function which(command: string): string | null {
  const names = executableNames(command);
  if (path.dirname(command) !== ".") return names.find(isFile) ?? null;
  const folders = (process.env.PATH ?? "").split(path.delimiter).filter((folder) => folder !== "");
  for (const folder of folders) {
    for (const name of names) {
      const candidate = path.join(folder, name);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

export function resolveReal(location: string): string {
  const absolute = path.resolve(location);
  const missing: string[] = [];
  let existing = absolute;
  for (;;) {
    try {
      return path.join(realpathSync.native(existing), ...missing);
    } catch {
      const parent = path.dirname(existing);
      if (parent === existing) return absolute;
      missing.unshift(path.basename(existing));
      existing = parent;
    }
  }
}

export function relativeTo(root: string, child: string): string | null {
  const relative = path.relative(root, child);
  const isOutside =
    relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  if (isOutside) return null;
  return relative.split(path.sep).join("/") || ".";
}

export function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export function readJson<Value>(file: string, fallback: Value): Value {
  let text: string;
  try {
    text = readFileSync(file, "utf-8");
  } catch (error) {
    if (isMissingFile(error)) return fallback;
    throw error;
  }
  try {
    return JSON.parse(text) as Value;
  } catch (error) {
    throw new InvalidValueError(`${file}: ${errorText(error)}`);
  }
}

const TEMPORARY_SUFFIX_BYTES: number = 4;

export function writeTextAtomic(file: string, text: string, options: { mode?: number } = {}): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomBytes(TEMPORARY_SUFFIX_BYTES).toString("hex")}.tmp`;
  writeFileSync(temporary, text, { encoding: "utf-8", mode: options.mode });
  renameSync(temporary, file);
}

export function writeJson(file: string, data: unknown, options: { mode?: number } = {}): void {
  writeTextAtomic(file, `${JSON.stringify(data, null, 2)}\n`, options);
}

export function readText(file: string): string {
  return readFileSync(file, "utf-8").replace(/\r\n?/g, "\n");
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function fileStamp(file: string): string | null {
  try {
    const stats = statSync(file, { bigint: true });
    return `${stats.mtimeNs}:${stats.size}`;
  } catch {
    return null;
  }
}
