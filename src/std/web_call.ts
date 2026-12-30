/** What the HTTP clients of outside services share: a JSON call that retries once on a 429, a download capped by size, and the reconnect back-off. */
import { sleep } from "./aio.ts";
import { type Json, networkFailureText, OperatingSystemError } from "./compat.ts";

/** How long a call waits for an answer when its caller gave no signal. */
export const CALL_TIMEOUT_MS = 30_000;
const BACKOFF_MAX_MS = 30_000;

/** Waits `ms`; returns early when `signal` aborts. */
export const sleepQuietly = (ms: number, signal?: AbortSignal): Promise<void> =>
  sleep(ms, signal).catch(() => {});

/** Waits the back-off after `failures` failures in a row: `base_ms` doubling, at most 30 s. */
export const backoff = (base_ms: number, failures: number, signal?: AbortSignal): Promise<void> =>
  sleepQuietly(Math.min(base_ms * 2 ** failures, BACKOFF_MAX_MS), signal);

export interface JsonCall {
  readonly fetchFn: typeof fetch;
  readonly url: string;
  readonly init: RequestInit;
  /** how the service is named in an error: `<service> unreachable: ...` */
  readonly service: string;
  readonly signal?: AbortSignal;
  /** Seconds a 429 asks to wait, from its headers and body. */
  readonly retryAfter: (res: Response, json: Json) => number;
}

/**
 * The answer to `call`: the response, its text, and the text read as JSON (`{}` when it is none
 * or is not JSON). A 429 waits `retryAfter` and tries once more; a call that cannot be made is an
 * OSError. The caller reads `res.ok` and what the service says in its own words.
 */
export async function jsonCall(
  call: JsonCall,
): Promise<{ res: Response; text: string; json: Json }> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await call.fetchFn(call.url, {
        ...call.init,
        signal: call.signal ?? AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (e) {
      throw new OperatingSystemError(`${call.service} unreachable: ${networkFailureText(e)}`);
    }
    const text = await res.text().catch(() => "");
    let json: Json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {}; // an answer that is no JSON (an HTML error page) says nothing more than its status
    }
    if (res.status === 429 && attempt === 0) {
      await sleep(call.retryAfter(res, json) * 1000, call.signal);
      continue;
    }
    return { res, text, json };
  }
}

/** The body of `res`, read up to `limit` bytes: past them it stops and throws. */
export async function readCapped(res: Response, limit: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = res.body?.getReader();
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          await reader.cancel().catch(() => {});
          throw new Error(`more than ${limit} bytes`);
        }
        parts.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  const all = Buffer.concat(parts);
  return new Uint8Array(all.buffer, all.byteOffset, all.length);
}
