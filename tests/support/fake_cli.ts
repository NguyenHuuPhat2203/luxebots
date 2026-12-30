import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ClaudeAuth } from "../../src/brains/auth.ts";
import { ClaudeCli } from "../../src/brains/claude_cli.ts";
import { Secrets } from "../../src/core/secrets.ts";
import type { openConsole } from "../../src/std/proc.ts";
import { temporaryFolder } from "./helpers.ts";

export function keyAnswering(status: number): typeof fetch {
  return (async () => new Response("{}", { status })) as typeof fetch;
}

export interface FakeAuthOptions {
  cliTimeoutMs?: number;
  fetchFn?: typeof fetch;
  secrets?: Secrets;
  openWindow?: typeof openConsole;
}

export interface FakeCli {
  auth: (configDir: string, options?: FakeAuthOptions) => ClaudeAuth;
  calls: () => string[][];
}

const SKIP_LOADING_FIRST_ARGUMENT: string = `const M = require('module'); const load = M._load;
M._load = function (request, parent, isMain) { return isMain ? undefined : load.apply(this, arguments); };`;

function loggingBody(log: string, out: string, exitCode: number): string {
  return `const fs = require('fs');
const a = ['auth', ...process.argv.slice(2)];
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + "\\n");
console.log(${JSON.stringify(out)});
process.exit(${exitCode});`;
}

export function fakeCli(options: { out?: string; exit?: number; script?: string } = {}): FakeCli {
  const dir = temporaryFolder();
  const log = path.join(dir, "calls.log");
  const out = options.out ?? JSON.stringify({ loggedIn: true });
  const body = options.script ?? loggingBody(log, out, options.exit ?? 0);
  const script = path.join(dir, "fake.js");
  writeFileSync(script, `${SKIP_LOADING_FIRST_ARGUMENT}\n${body}`);
  const nodeOptions = `--require "${script.replaceAll("\\", "/")}"`;
  appendFileSync(log, "");
  return {
    auth: (configDir: string, authOptions: FakeAuthOptions = {}) =>
      new ClaudeAuth(configDir, {
        cli: new ClaudeCli({ find: () => process.execPath }),
        cliTimeoutMs: authOptions.cliTimeoutMs,
        fetchFn: authOptions.fetchFn ?? keyAnswering(200),
        secrets: authOptions.secrets ?? Secrets.inHome(path.dirname(configDir)),
        openWindow: authOptions.openWindow ?? (async () => spawn(process.execPath, ["-e", "0"])),
        env: { NODE_OPTIONS: nodeOptions },
      }),
    calls: () =>
      readFileSync(log, "utf-8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]),
  };
}
