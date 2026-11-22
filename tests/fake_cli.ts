import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpDir } from "./helpers.ts";

/** A stand-in for the `claude` binary, run by node; `bin` is what `ClaudeAuth` takes. */
export interface FakeCli {
  bin: () => string;
  /** The args of every run so far, oldest first. */
  calls: () => string[][];
  /** What `claude auth login` was sent on stdin ("" before). */
  code: () => string;
}

/**
 * A fake `claude`. It logs its args; `auth login` prints a URL and waits for one line of stdin;
 * anything else prints `out` and exits with `exit`. `js` replaces all of that when given.
 *
 * `bin` is node itself (a .cmd cannot be spawned directly on Windows): `NODE_OPTIONS` makes it
 * `--require` the script, and the script stops node from loading the first arg (`auth`) as a
 * program, so `process.argv` is [node, the path of "auth", ...the rest].
 * The last fake made is the one in force for the whole test file; its tests run one at a time.
 */
export function fakeCli(opts: { out?: string; exit?: number; js?: string } = {}): FakeCli {
  const dir = tmpDir();
  const log = path.join(dir, "calls.log");
  const codeFile = path.join(dir, "code");
  const q = (s: string) => JSON.stringify(s);
  const body =
    opts.js ??
    `const fs = require('fs');
const a = ['auth', ...process.argv.slice(2)];
fs.appendFileSync(${q(log)}, JSON.stringify(a) + "\\n");
if (a.includes('login')) {
  console.log('Open https://claude.ai/oauth/authorize?x=1 to sign in');
  process.stdin.once('data', (d) => { fs.writeFileSync(${q(codeFile)}, String(d)); process.exit(0); });
} else {
  console.log(${q(opts.out ?? JSON.stringify({ loggedIn: true }))});
  process.exit(${opts.exit ?? 0});
}`;
  const js = `const M = require('module'); const load = M._load;
M._load = function (request, parent, isMain) { return isMain ? undefined : load.apply(this, arguments); };
${body}`;
  const script = path.join(dir, "fake.js");
  writeFileSync(script, js);
  process.env.NODE_OPTIONS = `--require "${script.replaceAll("\\", "/")}"`;
  appendFileSync(log, "");
  return {
    bin: () => process.execPath,
    calls: () =>
      readFileSync(log, "utf-8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as string[]),
    code: () => (existsSync(codeFile) ? readFileSync(codeFile, "utf-8") : ""),
  };
}
