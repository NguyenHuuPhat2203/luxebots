/**
 * `node try.ts <program> <picture.png>`: starts a built package, waits until its window shows luxebots, keeps a
 * picture of it and quits it as a human does. It fails when any of that does not happen. GitHub Actions runs it on
 * every package (`.github/workflows/package.yml`); it needs port 8765 free.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const ORIGIN = "http://127.0.0.1:8765";
const DEBUG = "http://127.0.0.1:9333";
const START_MS = 5 * 60_000; // the portable exe unpacks itself first
const STOP_MS = 30_000;

const [program, picture] = process.argv.slice(2);
if (!program || !picture) throw new Error("usage: node try.ts <program> <picture.png>");

/** The JSON at `url`; null while nothing answers there. */
async function json<T>(url: string): Promise<T | null> {
  try {
    const reply = await fetch(url, { signal: AbortSignal.timeout(5000) });
    return (await reply.json()) as T;
  } catch {
    return null;
  }
}

/** The first answer of `look` that is not null or false. */
async function until<T>(what: string, ms: number, look: () => Promise<T | null | false>) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    const found = await look();
    if (found) return found;
  }
  throw new Error(`${what}: not within ${ms / 1000} s`);
}

/** One command of the DevTools protocol to the page or the browser at `address`. */
async function ask<T>(address: string, method: string, params: object = {}): Promise<T> {
  const socket = new WebSocket(address);
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }));
  socket.onmessage = (e) => {
    const { id, result } = JSON.parse(String(e.data)) as { id?: number; result: T };
    if (id === 1) resolve(result);
  };
  socket.onerror = () => reject(new Error(`${method}: no connection`));
  socket.onclose = () => reject(new Error(`${method}: closed without an answer`));
  return await promise.finally(() => socket.close());
}

interface Page {
  url: string;
  webSocketDebuggerUrl: string;
}

if (await json(`${ORIGIN}/api/status`)) throw new Error("another luxebots runs on port 8765");
spawn(program, ["--remote-debugging-port=9333"], { stdio: "inherit", detached: true }).unref();

await until("the core answers", START_MS, () => json(`${ORIGIN}/api/status`));
const page = await until("the window shows luxebots", 60_000, async () => {
  const pages = (await json<Page[]>(`${DEBUG}/json`)) ?? [];
  const own = pages.find((p) => p.url.startsWith(ORIGIN));
  if (!own) return null;
  const { result } = await ask<{ result: { value?: boolean } }>(
    own.webSocketDebuggerUrl,
    "Runtime.evaluate",
    { expression: "document.querySelector('.topbar') !== null && !!window.luxebotsApp" },
  );
  return result.value ? own : null;
});
await sleep(3000); // the fonts, the lists
const { data } = await ask<{ data: string }>(page.webSocketDebuggerUrl, "Page.captureScreenshot");
mkdirSync(path.dirname(picture), { recursive: true });
writeFileSync(picture, Buffer.from(data, "base64"));

const browser = await json<{ webSocketDebuggerUrl: string }>(`${DEBUG}/json/version`);
if (!browser) throw new Error("the app went away by itself");
await ask(browser.webSocketDebuggerUrl, "Browser.close").catch(() => {}); // it may leave before it answers
await until("it quits", STOP_MS, async () => {
  const left = await Promise.all([json(`${ORIGIN}/api/status`), json(`${DEBUG}/json/version`)]);
  return left.every((answer) => answer === null);
});
console.log(`${program}: started, showed its page, quit`);
