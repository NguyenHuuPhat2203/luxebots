import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ClaudeAuth } from "../../src/brains/auth.ts";
import { ClaudeCli } from "../../src/brains/claude_cli.ts";
import type { Secrets } from "../../src/core/secrets.ts";
import { tmpDir } from "./helpers.ts";

/** A `fetch` that answers HTTP `status` to the key check, whatever it is asked. */
export function keyAnswering(status: number): typeof fetch {
  return (async () => new Response("{}", { status })) as typeof fetch;
}

/** A stand-in for the `claude` binary, run by node. */
export interface FakeCli {
  /** A `ClaudeAuth` that runs this fake instead of the real binary. */
  auth: (
    configDir: string,
    opts?: { cliTimeoutMs?: number; fetchFn?: typeof fetch; secrets?: Secrets },
  ) => ClaudeAuth;
  /** The args of every run so far, oldest first. */
  calls: () => string[][];
  /** What `claude auth login` was sent on stdin ("" before). */
  code: () => string;
}

/**
 * A fake `claude`. It logs its args; `auth login` prints a URL and waits for one line of stdin;
 * anything else prints `out` and exits with `exit`. `js` replaces all of that when given.
 *
 * The binary is node itself (a .cmd cannot be spawned directly on Windows). Its `NODE_OPTIONS`
 * make it `--require` the script, which stops node from loading the first arg (`auth`) as a
 * program, so `process.argv` is [node, the path of "auth", ...the rest]. The option goes in
 * the `env` of the one `ClaudeAuth` made by `auth()`, never in this process's own.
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
  const nodeOptions = `--require "${script.replaceAll("\\", "/")}"`;
  appendFileSync(log, "");
  return {
    auth: (configDir, opts = {}) => {
      return new ClaudeAuth(configDir, {
        cli: new ClaudeCli({ find: () => process.execPath }),
        cliTimeoutMs: opts.cliTimeoutMs,
        fetchFn: opts.fetchFn ?? keyAnswering(200),
        secrets: opts.secrets,
        env: { NODE_OPTIONS: nodeOptions },
      });
    },
    calls: () =>
      readFileSync(log, "utf-8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as string[]),
    code: () => (existsSync(codeFile) ? readFileSync(codeFile, "utf-8") : ""),
  };
}
