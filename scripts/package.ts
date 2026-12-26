/**
 * `npm run package`: luxebots as one portable program for a Windows machine without Node,
 * `release/luxebots-<version>-win-<arch>.exe`. In it: this Node, the sources with their run-time
 * packages and the built web UI, zipped inside `launcher.cs`, which unpacks and runs them. Claude
 * Code is not in it: luxebots uses the one the machine has. It writes in `release/` only, installs
 * nothing on this machine, and publishes nothing.
 * ponytail: Windows only, with the Node that runs it, and not signed; another system needs its own launcher.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { VERSION } from "../src/core/release.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, "release");
const APP = path.join(OUT, "app");
const WINDOWS = process.env.SystemRoot ?? "C:\\Windows";

/** `npm <args>` in `cwd`, by the npm that runs this script. */
function npm(cwd: string, ...args: string[]): void {
  const cli = process.env.npm_execpath;
  if (cli === undefined) throw new Error("run it as: npm run package");
  execFileSync(process.execPath, [cli, ...args], { cwd, stdio: "inherit" });
}

/** Removes what this script makes on the way, and nothing else: an exe run in `release/` keeps its data there. */
function clean(): void {
  for (const made of ["app", "app.zip", "build.cs"])
    rmSync(path.join(OUT, made), { recursive: true, force: true });
}

if (process.platform !== "win32") throw new Error("the package is for Windows: build it there");
if (!existsSync(path.join(ROOT, "web", "node_modules"))) npm(path.join(ROOT, "web"), "ci");
npm(path.join(ROOT, "web"), "run", "build");

clean();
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
cpSync(process.execPath, path.join(APP, "node.exe"));

// Windows' own tar writes zips; the one of Git for Windows, often first on PATH, does not
const tar = path.join(WINDOWS, "System32", "tar.exe");
execFileSync(tar, ["-acf", path.join("..", "app.zip"), "*"], { cwd: APP, stdio: "inherit" });

/** Which build it is: a changed app unpacks beside the old one, also under the same version. */
const hash = createHash("sha256").update(readFileSync(path.join(OUT, "app.zip")));
const id = `${VERSION}-${hash.digest("hex").slice(0, 8)}`;
writeFileSync(
  path.join(OUT, "build.cs"),
  `using System.Reflection;
[assembly: AssemblyTitle("luxebots")]
[assembly: AssemblyProduct("luxebots")]
[assembly: AssemblyVersion("${VERSION}.0")]
static class Build { public const string Id = "${id}"; }
`,
);
const exe = `luxebots-${VERSION}-win-${process.arch}.exe`;
execFileSync(
  path.join(WINDOWS, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
  [
    "/nologo",
    "/optimize",
    "/warnaserror",
    `/out:${exe}`,
    "/resource:app.zip,app.zip",
    "/reference:System.IO.Compression.dll",
    "/reference:System.IO.Compression.FileSystem.dll",
    "build.cs",
    path.join("..", "scripts", "launcher.cs"),
  ],
  { cwd: OUT, stdio: "inherit" },
);
clean();
const file = path.join(OUT, exe);
console.log(`${file} (${Math.round(statSync(file).size / 1e6)} MB)`);
