import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const made: string[] = [];

process.on("exit", () => {
  for (const dir of made) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // a file still held open (Windows): the OS temp cleaner gets it
    }
  }
});

/** A fresh temporary directory, removed when the process exits (pytest's `tmp_path`). */
export function tmpDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "luxebots-"));
  made.push(dir);
  return dir;
}

/** Run `fn` with env vars set (`undefined` unsets), then put them back (`monkeypatch.setenv`). */
export async function withEnv<T>(
  vars: Record<string, string | undefined>,
  fn: () => T | Promise<T>,
): Promise<T> {
  const before = new Map(Object.keys(vars).map((k) => [k, process.env[k]]));
  const apply = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  for (const [k, v] of Object.entries(vars)) apply(k, v);
  try {
    return await fn();
  } finally {
    for (const [k, v] of before) apply(k, v);
  }
}
