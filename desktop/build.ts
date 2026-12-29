/**
 * `npm run build` here: the desktop app for the system that builds it.
 * Windows: two packages with the same files in both.
 * `release/luxebots-<version>-portable.exe` is opened where it is (`portable.nsi`). `release/luxebots-<version>-setup.exe`
 * asks where to install, for one user without admin rights, with shortcuts and an entry in Windows'
 * list of apps (`installer.nsh`).
 * macOS: `release/luxebots-<version>-portable-mac-<arch>.zip`, a folder with `luxebots.app`, which keeps its data beside it.
 * Everything the build downloads stays in `.cache/` beside it; it
 * installs nothing on this machine and publishes nothing.
 * ponytail: for the architecture that builds it, and not signed (macOS: signed by nobody, which its chips ask for).
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { readJson } from "../src/std/compat.ts";

const MAC = process.platform === "darwin";
if (!MAC && process.platform !== "win32")
  throw new Error("the app is for Windows and macOS: build it there");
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

/** `npm <args>` in `cwd`, by the npm that runs this script. The page's build needs more memory than Node takes on a machine with 8 GB. */
function npm(cwd: string, ...args: string[]): void {
  const cli = process.env.npm_execpath;
  if (cli === undefined) throw new Error("run it with npm run");
  execFileSync(process.execPath, [cli, ...args], {
    cwd,
    env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=4096" },
    stdio: "inherit",
  });
}

/** Builds the web UI and fills `dir`, emptied first, with what the core needs to run. Claude Code is not in it: luxebots uses the one the machine has. */
function stage(dir: string): void {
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
for (const name of ["main.ts", "core.ts", "preload.cjs", "icon.ico", "icon.png"])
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
    mac: {
      target: ["dir"],
      icon: path.join(HERE, "icon.png"),
      category: "public.app-category.developer-tools",
      identity: null, // `zipMac` signs it
    },
    afterPack: ({ appOutDir }) => {
      packed = appOutDir;
      if (!MAC) listInstalled(packed);
    },
    nsis: {
      artifactName: "luxebots-$" + "{version}-setup.$" + "{ext}",
      shortcutName: "luxebots",
      oneClick: false,
      include: path.join(HERE, "installer.nsh"),
    },
  },
});

/** The macOS app, signed by nobody, in a folder of its own and zipped with it. */
function zipMac(zip: string): void {
  const folder = path.join(OUT, "desktop", "luxebots-portable");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder);
  const bundle = path.join(folder, "luxebots.app");
  renameSync(path.join(packed, "luxebots.app"), bundle);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle], { stdio: "inherit" });
  rmSync(zip, { force: true });
  execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", folder, zip]);
}

/** The app as one Windows program that unpacks itself. */
async function portableExe(exe: string): Promise<void> {
  // electron-builder's own way to the NSIS compiler it downloads; not public, so an update of it may move it
  const { getMakeNsisPath } = await import("app-builder-lib/out/toolsets/windows.js");
  const nsis = await getMakeNsisPath(undefined);
  const values = {
    APP: packed,
    OUT: exe,
    BUILD: Date.now(),
    VERSION: version,
    ICON: path.join(HERE, "icon.ico"),
    INSTALLED,
  };
  const defines = Object.entries(values).map(([k, v]) => `-D${k}=${v}`);
  execFileSync(nsis.path, ["-V2", "-WX", ...defines, path.join(HERE, "portable.nsi")], {
    env: { ...process.env, ...nsis.env },
    stdio: "inherit",
  });
}

const files: string[] = [];
if (MAC) {
  files.push(path.join(OUT, `luxebots-${version}-portable-mac-${process.arch}.zip`));
  zipMac(files[0]);
} else {
  const setup = made.find((f) => f.endsWith("-setup.exe"));
  if (setup === undefined) throw new Error("no installer was made");
  files.push(path.join(OUT, path.basename(setup)));
  cpSync(setup, files[0]);
  files.push(path.join(OUT, `luxebots-${version}-portable.exe`));
  await portableExe(files[1]);
}
for (const file of files) console.log(`${file} (${Math.round(statSync(file).size / 1e6)} MB)`);
