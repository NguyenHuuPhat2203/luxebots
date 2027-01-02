import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach } from "node:test";
import { temporaryFolder } from "./helpers.ts";

const STALE_TEMP_MS: number = 60 * 60_000;

function removeUnlessHeldOpen(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch (error) {
    process.emitWarning(`left for a later run: ${folder} (${String(error)})`);
  }
}

function removeIfStale(folder: string): void {
  const stats = statSync(folder, { throwIfNoEntry: false });
  if (stats !== undefined && Date.now() - stats.mtimeMs > STALE_TEMP_MS) {
    removeUnlessHeldOpen(folder);
  }
}

function useOwnTempFolder(): void {
  const testTempRoot = path.join(realpathSync.native(tmpdir()), "lxt");
  mkdirSync(testTempRoot, { recursive: true });
  for (const leftover of readdirSync(testTempRoot))
    removeIfStale(path.join(testTempRoot, leftover));
  const processTempDir = mkdtempSync(path.join(testTempRoot, "t"));
  for (const name of ["TEMP", "TMP", "TMPDIR"]) process.env[name] = processTempDir;
  process.env.LUXEBOTS_KEYS = path.join(processTempDir, "keys");
  process.on("exit", () => removeUnlessHeldOpen(processTempDir));
}

function isolateGitFromDeveloperCredentialsAndNetwork(): void {
  const gitConfig = path.join(temporaryFolder(), "gitconfig");
  writeFileSync(
    gitConfig,
    "[user]\n\tname = Tester\n\temail = tester@local\n[init]\n\tdefaultBranch = main\n",
  );
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CONFIG_GLOBAL = gitConfig;
  process.env.GIT_ALLOW_PROTOCOL = "file";
  process.env.GIT_TERMINAL_PROMPT = "0";
}

useOwnTempFolder();
isolateGitFromDeveloperCredentialsAndNetwork();

beforeEach(() => {
  process.env.LUXEBOTS_HOME = temporaryFolder();
});
