/**
 * `npm run build` here: the desktop app for Windows in its two packages, with the same files in both.
 * `release/luxebots-<version>-portable.exe` is opened where it is (`portable.nsi`). `release/luxebots-<version>-setup.exe`
 * asks where to install, for one user without admin rights, with shortcuts and an entry in Windows'
 * list of apps (`installer.nsh`). Everything the build downloads stays in `.cache/` beside it; it
 * installs nothing on this machine and publishes nothing.
 * ponytail: Windows only, for the architecture that builds it, and not signed.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { readJson } from "../src/std/compat.ts";

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, "..");
const OUT = path.join(ROOT, "release");
const CACHE = path.join(HERE, ".cache");
mkdirSync(CACHE, { recursive: true });
// electron-builder's own tools are CommonJS; without this file they are read as this package's modules
writeFileSync(path.join(CACHE, "package.json"), "{}");
process.env.ELECTRON_BUILDER_CACHE = path.join(CACHE, "electron-builder");
process.env.electron_config_cache = path.join(CACHE, "electron");
await import("electron"); // downloads Electron the first time
const { build } = await import("electron-builder"); // reads the variables above as it loads
// its own way to the NSIS compiler it downloads; not public, so an update of electron-builder may move it
const { getMakeNsisPath } = await import("app-builder-lib/out/toolsets/windows.js");

/** `npm <args>` in `cwd`, by the npm that runs this script. */
function npm(cwd: string, ...args: string[]): void {
  const cli = process.env.npm_execpath;
  if (cli === undefined) throw new Error("run it with npm run");
  execFileSync(process.execPath, [cli, ...args], { cwd, stdio: "inherit" });
}

/** Builds the web UI and fills `dir`, emptied first, with what the core needs to run. Claude Code is not in it: luxebots uses the one the machine has. */
function stage(dir: string): void {
  if (process.platform !== "win32") throw new Error("the app is for Windows: build it there");
  if (!existsSync(path.join(ROOT, "ui", "node_modules"))) npm(path.join(ROOT, "ui"), "ci");
  npm(path.join(ROOT, "ui"), "run", "build");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const name of [
    "src",
    "package.json",
    "package-lock.json",
    "LICENSE",
    path.join("ui", "dist"),
  ])
    cpSync(path.join(ROOT, name), path.join(dir, name), { recursive: true });
  // the optional packages are Claude Code's own program, 370 MB of it for this system
  npm(dir, "ci", "--omit=dev", "--omit=optional", "--ignore-scripts", "--no-audit", "--no-fund");
  // the core reads a PDF's words with `legacy/` and `cmaps/`; the page has what it needs in its own build
  for (const name of ["build", "web", "image_decoders", "types", "wasm", "iccs", "standard_fonts"])
    rmSync(path.join(dir, "node_modules", "pdfjs-dist", name), { recursive: true });
}

const dir = path.join(OUT, "desktop-app");
stage(dir);
for (const name of ["main.ts", "core.ts", "preload.cjs", "icon.ico"])
  cpSync(path.join(HERE, name), path.join(dir, "desktop", name));
const { name, version, license, type, dependencies } = readJson<Record<string, unknown>>(
  path.join(dir, "package.json"),
  {},
);
writeFileSync(
  path.join(dir, "package.json"),
  JSON.stringify({
    ...{ name, version, license, type, dependencies },
    main: "desktop/main.ts",
    description: "luxebots",
    author: "luxebots",
  }),
);

const INSTALLED = path.join(OUT, "desktop", "installed.nsh");

/** The names a package puts in its folder, as the commands that remove them and nothing else there. */
function listInstalled(folder: string): void {
  const lines = readdirSync(folder, { withFileTypes: true }).map(
    (f) => `  ${f.isDirectory() ? "RMDir /r" : "Delete"} "$INSTDIR\\${f.name}"`,
  );
  writeFileSync(INSTALLED, ["!macro removeInstalled", ...lines, "!macroend", ""].join("\n"));
}

let packed = "";
const made = await build({
  projectDir: HERE,
  publish: "never",
  config: {
    appId: "dev.luxebots.app", // never changes: Windows finds the installed app by it
    productName: "luxebots",
    directories: { app: dir, output: path.join(OUT, "desktop") },
    electronDist: path.join(HERE, "node_modules", "electron", "dist"),
    electronLanguages: ["en-US", "vi"],
    npmRebuild: false,
    asar: false, // Node strips the types of the .ts files on disk
    win: {
      target: ["nsis"],
      icon: path.join(HERE, "icon.ico"),
    },
    afterPack: ({ appOutDir }) => {
      packed = appOutDir;
      listInstalled(packed);
    },
    nsis: {
      artifactName: "luxebots-$" + "{version}-setup.$" + "{ext}",
      shortcutName: "luxebots",
      oneClick: false,
      include: path.join(HERE, "installer.nsh"),
    },
  },
});
const setup = made.find((f) => f.endsWith("-setup.exe"));
if (setup === undefined) throw new Error("no installer was made");
cpSync(setup, path.join(OUT, path.basename(setup)));

const portable = path.join(OUT, `luxebots-${version}-portable.exe`);
const nsis = await getMakeNsisPath(undefined);
const values = {
  APP: packed,
  OUT: portable,
  BUILD: Date.now(),
  VERSION: version,
  ICON: path.join(HERE, "icon.ico"),
  INSTALLED,
};
execFileSync(
  nsis.path,
  [
    "-V2",
    "-WX",
    ...Object.entries(values).map(([k, v]) => `-D${k}=${v}`),
    path.join(HERE, "portable.nsi"),
  ],
  { env: { ...process.env, ...nsis.env }, stdio: "inherit" },
);
for (const file of [path.join(OUT, path.basename(setup)), portable])
  console.log(`${file} (${Math.round(statSync(file).size / 1e6)} MB)`);
