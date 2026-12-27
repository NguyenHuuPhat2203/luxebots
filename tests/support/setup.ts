// Preloaded by `node --test --import ./tests/support/setup.ts`: never read the developer's real
// .luxebots (custom agents, settings) from a test. Replaces conftest.py's `_isolated_home`.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach } from "node:test";
import { tmpDir } from "./helpers.ts";

// Everything a test makes in the temp folder is in one folder of this process. A database still open
// when it exits keeps its files on Windows, so what older runs left is removed by the next ones.
const all = path.join(tmpdir(), "lxt");
mkdirSync(all, { recursive: true });
for (const name of readdirSync(all)) {
  const old = path.join(all, name);
  try {
    if (Date.now() - statSync(old).mtimeMs > 3_600_000)
      rmSync(old, { recursive: true, force: true });
  } catch {
    // another process removes it too
  }
}
const own = mkdtempSync(path.join(all, "t"));
for (const name of ["TEMP", "TMP", "TMPDIR"]) process.env[name] = own;
process.on("exit", () => {
  try {
    rmSync(own, { recursive: true, force: true });
  } catch {
    // a file still open: a later run removes it
  }
});

// Every git a test runs (its own setup commands too) reads neither the system's nor the
// developer's git config, so no credential helper of theirs is ever asked for a password, and it
// reaches no network: a remote can only be a local path. A test that pushed to an https remote
// once sent the developer's stored GitLab credential to gitlab.com.
const gitConfig = path.join(tmpDir(), "gitconfig");
writeFileSync(
  gitConfig,
  "[user]\n\tname = Tester\n\temail = tester@local\n[init]\n\tdefaultBranch = main\n",
);
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_CONFIG_GLOBAL = gitConfig;
process.env.GIT_ALLOW_PROTOCOL = "file";
process.env.GIT_TERMINAL_PROMPT = "0";

beforeEach(() => {
  process.env.LUXEBOTS_HOME = tmpDir();
});
