import { sleep } from "./aio.ts";
import { networkFailureText, SystemFailureError } from "./errors.ts";
import type { Json } from "./values.ts";

export const CALL_TIMEOUT_MS: number = 30_000;
const BACKOFF_MAX_MS: number = 30_000;
const TOO_MANY_REQUESTS: number = 429;

function ignoreFailure(): void {}

export const sleepQuietly = (ms: number, signal?: AbortSignal): Promise<void> =>
  sleep(ms, signal).catch(ignoreFailure);

export const backoff = (baseMs: number, failures: number, signal?: AbortSignal): Promise<void> =>
  sleepQuietly(Math.min(baseMs * 2 ** failures, BACKOFF_MAX_MS), signal);

export interface JsonCall {
  readonly fetchFn: typeof fetch;
  readonly url: string;
  readonly init: RequestInit;
  readonly service: string;
  readonly signal?: AbortSignal;
  readonly retryAfter: (response: Response, json: Json) => number;
}

interface JsonReply {
  response: Response;
  text: string;
  json: Json;
}

async function send(call: JsonCall): Promise<Response> {
  try {
    return await call.fetchFn(call.url, {
      ...call.init,
      signal: call.signal ?? AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (error) {
    throw new SystemFailureError(`${call.service} unreachable: ${networkFailureText(error)}`);
  }
}

function isJsonContainer(value: unknown): value is Json {
  return typeof value === "object" && value !== null;
}

function jsonOrEmpty(text: string): Json {
  if (text === "") return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return isJsonContainer(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export async function jsonCall(call: JsonCall): Promise<JsonReply> {
  for (let attempt = 0; ; attempt++) {
    const response = await send(call);
    const text = await response.text().catch(() => "");
    const json = jsonOrEmpty(text);
    if (response.status !== TOO_MANY_REQUESTS || attempt > 0)
      return { response: response, text, json };
    await sleep(call.retryAfter(response, json) * 1000, call.signal);
  }
}

async function readParts(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  limit: number,
): Promise<Uint8Array[]> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    size += read.value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(ignoreFailure);
      throw new Error(`more than ${limit} bytes`);
    }
    parts.push(read.value);
  }
  return parts;
}

export async function readCapped(response: Response, limit: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  let parts: Uint8Array[] = [];
  if (reader) {
    try {
      parts = await readParts(reader, limit);
    } finally {
      reader.releaseLock();
    }
  }
  const all = Buffer.concat(parts);
  return new Uint8Array(all.buffer, all.byteOffset, all.length);
}
