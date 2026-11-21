/** Python's small standard-library pieces that Node lacks: errors, isoformat, round, shutil.which. */
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import path from "node:path";

export class ValueError extends Error {
  override name = "ValueError";
}

export class KeyError extends Error {
  override name = "KeyError";
}

/** Python's `OSError`: why a file, a process or the network failed. */
export class OSError extends Error {
  override name = "OSError";
}

/** True for `OSError` and for Node system errors (ENOENT, EACCES, ECONNREFUSED, ETIMEDOUT...). */
export function isOSError(e: unknown): boolean {
  return e instanceof OSError || (e instanceof Error && "code" in e && typeof e.code === "string");
}

/** `datetime.now().isoformat(timespec="seconds")`: local time, `YYYY-MM-DDTHH:MM:SS`, no zone. */
export function isoSeconds(d: Date = new Date()): string {
  const p = (n: number, width = 2) => String(n).padStart(width, "0");
  return (
    `${p(d.getFullYear(), 4)}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
    `T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  );
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** `shutil.which`: the file `cmd` names on PATH (with PATHEXT on Windows), or null. */
export function which(cmd: string): string | null {
  const win = process.platform === "win32";
  const exts = win
    ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((e) => e !== "")
    : [""];
  // A name that already ends in an extension is tried as it is; otherwise each extension is added.
  const names =
    win && exts.some((e) => cmd.toLowerCase().endsWith(e.toLowerCase()))
      ? [cmd]
      : exts.map((e) => cmd + e);
  if (path.dirname(cmd) !== ".") return names.find(isFile) ?? null;
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter((d) => d !== "");
  for (const dir of win ? [process.cwd(), ...dirs] : dirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      if (isFile(full)) return full;
    }
  }
  return null;
}

/** Python `round(x, ndigits)`: half to even, on the exact binary value of `x`. */
export function pyRound(x: number, ndigits = 0): number {
  if (!Number.isFinite(x)) return x;
  if (ndigits <= 0) {
    const m = 10 ** -ndigits;
    return roundHalfEven(x / m) * m;
  }
  if (ndigits > 22 || Math.abs(x) >= 2 ** 52) return x;
  // toFixed rounds an exact tie up; Python rounds it to the even digit.
  const exact = Math.abs(x).toFixed(ndigits + 25);
  const frac = exact.split(".")[1];
  if (frac.slice(ndigits) === `5${"0".repeat(24)}` && Number(frac[ndigits - 1]) % 2 === 0) {
    return Math.sign(x) * Number(exact.slice(0, exact.length - 25));
  }
  return Number(x.toFixed(ndigits));
}

function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  const r = diff < 0.5 ? floor : diff > 0.5 ? floor + 1 : floor % 2 === 0 ? floor : floor + 1;
  return r === 0 && (x < 0 || Object.is(x, -0)) ? -0 : r;
}

/**
 * Order of `sorted(paths)` for Path objects: on Windows `PureWindowsPath` compares its
 * lower-cased parts, so `a2` sorts before `b` and `B` before `C`; elsewhere plain code points.
 * Ties fall back to the original strings. Plain `str` sorts stay case-sensitive: not this.
 */
export function comparePaths(a: string, b: string): number {
  const [x, y] = process.platform === "win32" ? [a.toLowerCase(), b.toLowerCase()] : [a, b];
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
}
