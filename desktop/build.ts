/**
 * `npm run build` here: the installer of the desktop app for Windows,
 * `release/luxebots-<version>-setup.exe`. It installs for one user without admin rights, with
 * shortcuts and an entry in Windows' list of apps. Everything it downloads stays in `.cache/`
 * beside it; it installs nothing on this machine and publishes nothing.
 * ponytail: Windows only, for the architecture that builds it, and not signed.
 */
import { cpSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { OUT, stage } from "../scripts/stage.ts";
import { readJson } from "../src/std/compat.ts";

const HERE = import.meta.dirname;
const CACHE = path.join(HERE, ".cache");
mkdirSync(CACHE, { recursive: true });
// electron-builder's own tools are CommonJS; without this file they are read as this package's modules
writeFileSync(path.join(CACHE, "package.json"), "{}");
process.env.ELECTRON_BUILDER_CACHE = path.join(CACHE, "electron-builder");
process.env.electron_config_cache = path.join(CACHE, "electron");
await import("electron"); // downloads Electron the first time
const { build } = await import("electron-builder"); // reads the variables above as it loads

const dir = path.join(OUT, "desktop-app");
stage(dir);
for (const name of ["main.ts", "core.ts", "preload.cjs", "icon.png"])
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
    win: { target: "nsis", icon: path.join(HERE, "icon.png") },
    nsis: { artifactName: "luxebots-$" + "{version}-setup.$" + "{ext}", shortcutName: "luxebots" },
  },
});
const setup = made.find((f) => f.endsWith(".exe"));
if (setup === undefined) throw new Error("no installer was made");
const file = path.join(OUT, path.basename(setup));
cpSync(setup, file);
console.log(`${file} (${Math.round(statSync(file).size / 1e6)} MB)`);
