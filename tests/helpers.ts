import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { ClaudeAuth } from "../src/auth.ts";

const made: string[] = [];

process.on("exit", () => {
  for (const dir of made) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // a file still held open (Windows): the OS temp cleaner gets it
    }
  }
});

/** A fresh temporary directory, removed when the process exits (pytest's `tmp_path`). */
export function tmpDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "luxebots-"));
  made.push(dir);
  return dir;
}

/** Run `fn` with env vars set (`undefined` unsets), then put them back (`monkeypatch.setenv`). */
export async function withEnv<T>(
  vars: Record<string, string | undefined>,
  fn: () => T | Promise<T>,
): Promise<T> {
  const before = new Map(Object.keys(vars).map((k) => [k, process.env[k]]));
  const apply = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  for (const [k, v] of Object.entries(vars)) apply(k, v);
  try {
    return await fn();
  } finally {
    for (const [k, v] of before) apply(k, v);
  }
}

/** What the tests need of an app from `createApp`: its request handler and its shutdown. */
interface Servable {
  handler: RequestListener;
  stop?(): Promise<void>;
}

/** The app on a free port of this machine (starlette's `TestClient`): call it with `fetch`. */
export async function startServer(app: Servable): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer(app.handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      await app.stop?.();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** `ClaudeAuth` that is logged in (or not, with `ok = false`) and never runs `claude`. */
export class FakeAuth extends ClaudeAuth {
  ok = true;

  constructor() {
    super("unused");
  }

  override async status(): Promise<Record<string, unknown>> {
    return { loggedIn: this.ok };
  }

  /** Answers from `ok` at every call: the real one keeps its answer for 30 s. */
  override async loggedIn(): Promise<boolean> {
    return this.ok;
  }
}
