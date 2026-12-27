/** What both packages for Windows carry: the sources with their run-time packages and the built web UI, in one folder. */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "..");
export const OUT = path.join(ROOT, "release");

/** `npm <args>` in `cwd`, by the npm that runs this script. */
function npm(cwd: string, ...args: string[]): void {
  const cli = process.env.npm_execpath;
  if (cli === undefined) throw new Error("run it with npm run");
  execFileSync(process.execPath, [cli, ...args], { cwd, stdio: "inherit" });
}

/** Builds the web UI and fills `dir`, emptied first, with what luxebots needs to run. Claude Code is not in it: luxebots uses the one the machine has. */
export function stage(dir: string): void {
  if (process.platform !== "win32") throw new Error("the package is for Windows: build it there");
  if (!existsSync(path.join(ROOT, "web", "node_modules"))) npm(path.join(ROOT, "web"), "ci");
  npm(path.join(ROOT, "web"), "run", "build");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const name of [
    "src",
    "package.json",
    "package-lock.json",
    "LICENSE",
    path.join("web", "dist"),
  ])
    cpSync(path.join(ROOT, name), path.join(dir, name), { recursive: true });
  // the optional packages are Claude Code's own program, 370 MB of it for this system
  npm(dir, "ci", "--omit=dev", "--omit=optional", "--ignore-scripts", "--no-audit", "--no-fund");
}
