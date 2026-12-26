/**
 * `npm run package`: luxebots as one folder that runs on a Windows machine without Node, zipped:
 * `release/luxebots-<version>-win-<arch>.zip`. In it: this Node, the sources with their run-time
 * packages, the built web UI and `luxebots.cmd`. Claude Code is not in it: luxebots uses the one
 * the machine has. It writes in `release/` only, installs nothing on this machine, and publishes nothing.
 * ponytail: Windows only, with the Node that runs it; another system needs its own launcher and Node.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { VERSION } from "../src/core/release.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, "release");
/** One name in every version, so that a new zip unpacked over an old folder replaces its files. */
const TOP = path.join(OUT, "luxebots");
const APP = path.join(TOP, "app");

/**
 * A double click starts the app and opens the page; `luxebots chat` keeps the folder it is typed
 * in. State is beside the launcher, so the folder can be moved or deleted as a whole.
 */
const LAUNCHER = `@echo off
setlocal
if not defined LUXEBOTS_HOME set "LUXEBOTS_HOME=%~dp0data"
if /i "%~1"=="chat" goto run
cd /d "%~dp0"
if "%~1"=="" goto app
:run
"%~dp0node.exe" "%~dp0app\\src\\cli.ts" %*
exit /b %errorlevel%
:app
title luxebots
echo luxebots runs while this window is open.
"%~dp0node.exe" "%~dp0app\\src\\cli.ts" --open
if errorlevel 1 pause
`;

const README = `luxebots ${VERSION}

Start: double-click luxebots.cmd. The page opens at http://127.0.0.1:8765.
Stop:  close the window.

You need Claude Code on this machine: https://code.claude.com/docs/en/setup
luxebots uses it as it is and never installs or updates it by itself. Sign in once in
luxebots (Settings, Account); your own Claude Code sign-in is not touched.

Your data is in data\\ (the sign-in, chats, settings) and workspaces\\ (the default project).
Update: stop luxebots, delete app\\, then unpack the new zip over this folder.
Remove: delete this folder. Nothing else on the machine was changed.
`;

/** `npm <args>` in `cwd`, by the npm that runs this script. */
function npm(cwd: string, ...args: string[]): void {
  const cli = process.env.npm_execpath;
  if (cli === undefined) throw new Error("run it as: npm run package");
  execFileSync(process.execPath, [cli, ...args], { cwd, stdio: "inherit" });
}

if (process.platform !== "win32") throw new Error("the package is for Windows: build it there");
if (!existsSync(path.join(ROOT, "web", "node_modules"))) npm(path.join(ROOT, "web"), "ci");
npm(path.join(ROOT, "web"), "run", "build");

rmSync(TOP, { recursive: true, force: true });
mkdirSync(APP, { recursive: true });
for (const name of [
  "src",
  "package.json",
  "package-lock.json",
  "LICENSE",
  path.join("web", "dist"),
])
  cpSync(path.join(ROOT, name), path.join(APP, name), { recursive: true });
// the optional packages are Claude Code's own program, 370 MB of it for this system
npm(APP, "ci", "--omit=dev", "--omit=optional", "--ignore-scripts", "--no-audit", "--no-fund");
cpSync(process.execPath, path.join(TOP, "node.exe"));
writeFileSync(path.join(TOP, "luxebots.cmd"), LAUNCHER.replaceAll("\n", "\r\n"));
writeFileSync(path.join(TOP, "README.txt"), README.replaceAll("\n", "\r\n"));

const zip = path.join(OUT, `luxebots-${VERSION}-win-${process.arch}.zip`);
rmSync(zip, { force: true });
// Windows' own tar writes zips; the one of Git for Windows, often first on PATH, does not
const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
execFileSync(tar, ["-acf", path.basename(zip), "luxebots"], { cwd: OUT, stdio: "inherit" });
console.log(`${zip} (${Math.round(statSync(zip).size / 1e6)} MB)`);
