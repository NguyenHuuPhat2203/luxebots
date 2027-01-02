import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DEFAULT_PORT } from "../src/core/defaults.ts";
import { ORIGIN } from "./identity.ts";

const DEVTOOLS_PORT: number = 9333;
const DEVTOOLS_ORIGIN: string = `http://127.0.0.1:${DEVTOOLS_PORT}`;
const UNPACK_AND_START_TIMEOUT_MS: number = 5 * 60_000;
const PAGE_TIMEOUT_MS: number = 60_000;
const QUIT_TIMEOUT_MS: number = 30_000;
const REQUEST_TIMEOUT_MS: number = 5_000;
const POLL_EVERY_MS: number = 500;
const FONTS_AND_LISTS_SETTLE_MS: number = 3_000;
const PAGE_IS_SHOWN: string = "document.querySelector('.topbar') !== null && !!window.luxebotsApp";

interface Reply {
  readonly id?: number;
  readonly result?: { readonly data?: string; readonly result?: { readonly value?: unknown } };
}

interface PollOptions<Found> {
  readonly what: string;
  readonly timeoutMs: number;
  readonly probe: () => Promise<Found | null>;
}

async function fetchJsonOrNull(url: string): Promise<unknown> {
  try {
    const reply = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    return await reply.json();
  } catch {
    return null;
  }
}

async function pollUntil<Found>({ what, timeoutMs, probe }: PollOptions<Found>): Promise<Found> {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(POLL_EVERY_MS)) {
    const found = await probe();
    if (found !== null) return found;
  }
  throw new Error(`${what}: not within ${timeoutMs / 1000} s`);
}

async function devtoolsCommand(
  address: string,
  method: string,
  params: object = {},
): Promise<Reply["result"]> {
  const socket = new WebSocket(address);
  const { promise, resolve, reject } = Promise.withResolvers<Reply["result"]>();
  socket.onopen = (): void => socket.send(JSON.stringify({ id: 1, method, params }));
  socket.onmessage = (event: MessageEvent): void => {
    const reply = JSON.parse(String(event.data)) as Reply;
    if (reply.id === 1) resolve(reply.result);
  };
  socket.onerror = (): void => reject(new Error(`${method}: no connection`));
  socket.onclose = (): void => reject(new Error(`${method}: closed without an answer`));
  return await promise.finally(() => socket.close());
}

function debuggerAddressOf(target: unknown): string | null {
  if (typeof target !== "object" || target === null) return null;
  const address = "webSocketDebuggerUrl" in target ? target.webSocketDebuggerUrl : null;
  return typeof address === "string" ? address : null;
}

function isOwnPage(target: unknown): boolean {
  if (typeof target !== "object" || target === null || !("url" in target)) return false;
  return typeof target.url === "string" && target.url.startsWith(ORIGIN);
}

async function shownPageAddress(): Promise<string | null> {
  const targets = await fetchJsonOrNull(`${DEVTOOLS_ORIGIN}/json`);
  const own = Array.isArray(targets) ? targets.find(isOwnPage) : undefined;
  const address = debuggerAddressOf(own);
  if (address === null) return null;
  const evaluated = await devtoolsCommand(address, "Runtime.evaluate", {
    expression: PAGE_IS_SHOWN,
  });
  return evaluated?.result?.value ? address : null;
}

async function takePicture(pageAddress: string, file: string): Promise<void> {
  const captured = await devtoolsCommand(pageAddress, "Page.captureScreenshot");
  if (captured?.data === undefined) throw new Error("the page gave no picture");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(captured.data, "base64"));
}

async function quitAsAHumanDoes(): Promise<void> {
  const browser = debuggerAddressOf(await fetchJsonOrNull(`${DEVTOOLS_ORIGIN}/json/version`));
  if (browser === null) throw new Error("the app went away by itself");
  await devtoolsCommand(browser, "Browser.close").catch((error: unknown) =>
    console.log(`it left before it answered: ${String(error)}`),
  );
  await pollUntil({
    what: "it quits",
    timeoutMs: QUIT_TIMEOUT_MS,
    probe: async () => {
      const urls = [`${ORIGIN}/api/status`, `${DEVTOOLS_ORIGIN}/json/version`];
      const left = await Promise.all(urls.map(fetchJsonOrNull));
      return left.every((answer) => answer === null) ? true : null;
    },
  });
}

const [program, picture] = process.argv.slice(2);
if (!program || !picture) throw new Error("usage: node try.ts <program> <picture.png>");

if (await fetchJsonOrNull(`${ORIGIN}/api/status`)) {
  throw new Error(`another luxebots runs on port ${DEFAULT_PORT}`);
}
const debugging = `--remote-debugging-port=${DEVTOOLS_PORT}`;
spawn(program, [debugging], { stdio: "inherit", detached: true }).unref();

await pollUntil({
  what: "the core answers",
  timeoutMs: UNPACK_AND_START_TIMEOUT_MS,
  probe: () => fetchJsonOrNull(`${ORIGIN}/api/status`),
});
const shownPage: string = await pollUntil({
  what: "the window shows luxebots",
  timeoutMs: PAGE_TIMEOUT_MS,
  probe: shownPageAddress,
});
await sleep(FONTS_AND_LISTS_SETTLE_MS);
await takePicture(shownPage, picture);
await quitAsAHumanDoes();
console.log(`${program}: started, showed its page, quit`);
