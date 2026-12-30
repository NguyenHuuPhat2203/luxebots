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
import type { AfterPackContext, Configuration } from "electron-builder";
import { readJson } from "../src/std/compat.ts";
import { APP_ID } from "./identity.ts";

const IS_MAC: boolean = process.platform === "darwin";
if (!IS_MAC && process.platform !== "win32") {
  throw new Error("the app is for Windows and macOS: build it there");
}
const DESKTOP_DIR: string = import.meta.dirname;
const ROOT: string = path.resolve(DESKTOP_DIR, "..");
const RELEASE_DIR: string = path.join(ROOT, "release");
const STAGED_APP_DIR: string = path.join(RELEASE_DIR, "desktop-app");
const BUILDER_OUTPUT_DIR: string = path.join(RELEASE_DIR, "desktop");
const INSTALLED_LIST_FILE: string = path.join(BUILDER_OUTPUT_DIR, "installed.nsh");
const CACHE_DIR: string = path.join(DESKTOP_DIR, ".cache");
const UI_BUILD_HEAP_MB: number = 4096;
const BYTES_PER_MB: number = 1e6;
const WITHOUT_BUNDLED_CLAUDE: string = "--omit=optional";
const PDFJS_FOLDERS_THE_CORE_NEVER_READS: readonly string[] = [
  "build",
  "web",
  "image_decoders",
  "types",
  "wasm",
  "iccs",
  "standard_fonts",
];
const SHIPPED_DESKTOP_FILES: readonly string[] = [
  "main.ts",
  "core.ts",
  "identity.ts",
  "preload.cjs",
  "icon.ico",
  "icon.png",
];

interface PackedApp {
  readonly builtFiles: string[];
  readonly packedAppDir: string;
}

function markCacheAsCommonJs(): void {
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(path.join(CACHE_DIR, "package.json"), "{}");
}

markCacheAsCommonJs();
process.env.ELECTRON_BUILDER_CACHE = path.join(CACHE_DIR, "electron-builder");
process.env.electron_config_cache = path.join(CACHE_DIR, "electron");
await import("electron");
const { build }: typeof import("electron-builder") = await import("electron-builder");

function runNpm(folder: string, ...commandArguments: string[]): void {
  const npmCli = process.env.npm_execpath;
  if (npmCli === undefined) throw new Error("run it with npm run");
  execFileSync(process.execPath, [npmCli, ...commandArguments], {
    cwd: folder,
    env: { ...process.env, NODE_OPTIONS: `--max-old-space-size=${UI_BUILD_HEAP_MB}` },
    stdio: "inherit",
  });
}

function buildPage(): void {
  const uiDir = path.join(ROOT, "ui");
  if (!existsSync(path.join(uiDir, "node_modules"))) runNpm(uiDir, "ci");
  runNpm(uiDir, "run", "build");
}

function installCoreDependencies(folder: string): void {
  runNpm(
    folder,
    "ci",
    "--omit=dev",
    WITHOUT_BUNDLED_CLAUDE,
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  );
  for (const name of PDFJS_FOLDERS_THE_CORE_NEVER_READS) {
    rmSync(path.join(folder, "node_modules", "pdfjs-dist", name), { recursive: true });
  }
}

function writeAppManifest(folder: string): string {
  const manifestFile = path.join(folder, "package.json");
  const { name, version, license, type, dependencies } = readJson<Record<string, unknown>>(
    manifestFile,
    {},
  );
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`package.json: version is not x.y.z: ${String(version)}`);
  }
  writeFileSync(
    manifestFile,
    JSON.stringify({
      ...{ name, version, license, type, dependencies },
      main: "desktop/main.ts",
      description: "luxebots",
      author: "luxebots",
    }),
  );
  return version;
}

function stageApp(folder: string): string {
  buildPage();
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const coreFiles = [
    "src",
    "package.json",
    "package-lock.json",
    "LICENSE",
    path.join("ui", "dist"),
  ];
  for (const name of coreFiles) {
    cpSync(path.join(ROOT, name), path.join(folder, name), { recursive: true });
  }
  installCoreDependencies(folder);
  for (const name of SHIPPED_DESKTOP_FILES) {
    cpSync(path.join(DESKTOP_DIR, name), path.join(folder, "desktop", name));
  }
  return writeAppManifest(folder);
}

function listInstalled(folder: string): void {
  const removals = readdirSync(folder, { withFileTypes: true }).map(
    (entry) => `  ${entry.isDirectory() ? "RMDir /r" : "Delete"} "$INSTDIR\\${entry.name}"`,
  );
  const macro = ["!macro removeInstalled", ...removals, "!macroend", ""];
  writeFileSync(INSTALLED_LIST_FILE, macro.join("\n"));
}

function builderConfiguration(onPacked: (appOutDir: string) => void): Configuration {
  return {
    appId: APP_ID,
    productName: "luxebots",
    directories: { app: STAGED_APP_DIR, output: BUILDER_OUTPUT_DIR },
    electronDist: path.join(DESKTOP_DIR, "node_modules", "electron", "dist"),
    electronLanguages: ["en-US", "vi"],
    npmRebuild: false,
    asar: false,
    win: { target: ["nsis"], icon: path.join(DESKTOP_DIR, "icon.ico") },
    mac: {
      target: ["dir"],
      icon: path.join(DESKTOP_DIR, "icon.png"),
      category: "public.app-category.developer-tools",
      identity: null,
    },
    afterPack: ({ appOutDir }: AfterPackContext): void => onPacked(appOutDir),
    nsis: {
      artifactName: "luxebots-$" + "{version}-setup.$" + "{ext}",
      shortcutName: "luxebots",
      oneClick: false,
      include: path.join(DESKTOP_DIR, "installer.nsh"),
    },
  };
}

async function packApp(): Promise<PackedApp> {
  const packed = Promise.withResolvers<string>();
  const config = builderConfiguration((appOutDir) => {
    if (!IS_MAC) listInstalled(appOutDir);
    packed.resolve(appOutDir);
  });
  const builtFiles = await build({ projectDir: DESKTOP_DIR, publish: "never", config });
  return { builtFiles, packedAppDir: await packed.promise };
}

function zipMac(packedAppDir: string, zip: string): void {
  const folder = path.join(BUILDER_OUTPUT_DIR, "luxebots-portable");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder);
  const bundle = path.join(folder, "luxebots.app");
  renameSync(path.join(packedAppDir, "luxebots.app"), bundle);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle], { stdio: "inherit" });
  rmSync(zip, { force: true });
  execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", folder, zip]);
}

async function makePortableExe(exe: string, packedAppDir: string, version: string): Promise<void> {
  const { getMakeNsisPath } = await import("app-builder-lib/out/toolsets/windows.js");
  const nsis = await getMakeNsisPath(undefined);
  const values = {
    APP: packedAppDir,
    OUT: exe,
    BUILD: Date.now(),
    VERSION: version,
    ICON: path.join(DESKTOP_DIR, "icon.ico"),
    INSTALLED: INSTALLED_LIST_FILE,
  };
  const defines = Object.entries(values).map(([name, value]) => `-D${name}=${value}`);
  const script = path.join(DESKTOP_DIR, "portable.nsi");
  execFileSync(nsis.path, ["-V2", "-WX", ...defines, script], {
    env: { ...process.env, ...nsis.env },
    stdio: "inherit",
  });
}

async function releaseMac({ packedAppDir }: PackedApp, version: string): Promise<string[]> {
  const zip = path.join(RELEASE_DIR, `luxebots-${version}-portable-mac-${process.arch}.zip`);
  zipMac(packedAppDir, zip);
  return [zip];
}

async function releaseWindows(packed: PackedApp, version: string): Promise<string[]> {
  const builtSetup = packed.builtFiles.find((file) => file.endsWith("-setup.exe"));
  if (builtSetup === undefined) throw new Error("no installer was made");
  const setupExe = path.join(RELEASE_DIR, path.basename(builtSetup));
  cpSync(builtSetup, setupExe);
  const portableExe = path.join(RELEASE_DIR, `luxebots-${version}-portable.exe`);
  await makePortableExe(portableExe, packed.packedAppDir, version);
  return [setupExe, portableExe];
}

const stagedVersion: string = stageApp(STAGED_APP_DIR);
const release: typeof releaseWindows = IS_MAC ? releaseMac : releaseWindows;
for (const file of await release(await packApp(), stagedVersion)) {
  console.log(`${file} (${Math.round(statSync(file).size / BYTES_PER_MB)} MB)`);
}
