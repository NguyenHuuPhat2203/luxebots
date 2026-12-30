// How the page talks to the server: pure, no React, so the transcript's history load (feed.ts) and node's tests use it too.
import type { PdfSpot } from "../../src/core/wire.ts";
import { PDF, type Pic } from "./composer.ts";
import type { Mode, Place } from "./types.ts";

/** A request init that sends `body` as JSON with `method`. */
export const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** What a request came to: its JSON body, or why it has none: the server's `error`, else `error <status>`, else that
 *  the server did not answer (`status` 0). `status` lets a caller act on 401, 403 or 404. */
export type Called<T> = { ok: true; body: T } | { ok: false; error: string; status: number };

let asking = 0;

/** Resolves once the page has asked the server for nothing for a moment, and no later than after `most` ms. */
export async function quiet(most: number): Promise<void> {
  const end = performance.now() + most;
  for (let calm = 0; calm < 2 && performance.now() < end; calm = asking > 0 ? 0 : calm + 1) {
    await new Promise((go) => setTimeout(go, 20)); // what came is drawn meanwhile, and may ask for more
  }
}

/** The one way the page talks to the server (the SSE stream and the SVG assets apart): it never throws, and a refusal,
 *  a plain-text 500 and a dead server all come back as `{ ok: false, error, status }` for the caller to show or act on.
 *  `T` is the body the route promises; `get` is the fetch to use (a test's). */
export async function call<T = Record<string, unknown>>(
  url: string,
  init?: RequestInit,
  get: typeof fetch = fetch,
): Promise<Called<T>> {
  asking++;
  try {
    const r = await get(url, init);
    const body = await r.json().catch(() => undefined);
    if (r.ok && body !== undefined) return { ok: true, body: body as T };
    return {
      ok: false,
      error: String((body as { error?: unknown } | undefined)?.error ?? `error ${r.status}`),
      status: r.status,
    };
  } catch {
    return { ok: false, error: "The server did not answer.", status: 0 };
  } finally {
    asking--;
  }
}

/** Latest wins: `start()` numbers an ask and gives back its `live()`, true until a newer ask starts, so a reply that comes
 *  after a newer ask was sent is dropped by whoever checks it. */
export class Latest {
  private n = 0;
  start(): () => boolean {
    const mine = ++this.n;
    return () => mine === this.n;
  }
}

/** POST `body` as JSON. */
export const post = <T = Record<string, unknown>>(url: string, body: unknown) =>
  call<T>(url, jsonInit("POST", body));

/** How a line reaches a chat whose developer works: `steer` goes into the running turn (it starts one when none runs),
 *  `follow_up` waits for the turn to end. `id` is the client's own: `delivered` and the transcript's line name it. `about`: the part of a PDF it asks about. */
export type Sending = { kind?: "steer" | "follow_up"; id?: string; about?: PdfSpot };

/** The body of POST /api/lobby: a line typed in `chat`, the model and effort picked, who a new task goes to and where it works, and its images and PDFs (an image's `name` stays in the browser). */
export const lobbyBody = (
  text: string,
  chat: string,
  pick: { model: string; effort: string; mode?: Mode; place?: Place },
  images: readonly Pic[] = [],
  sending: Sending = {},
) => ({
  text,
  chat,
  ...pick,
  ...(images.length && {
    images: images.map(({ media_type, data, name }) =>
      media_type === PDF ? { media_type, data, name } : { media_type, data },
    ),
  }),
  ...(sending.kind && { kind: sending.kind }),
  ...(sending.id && { id: sending.id }),
  ...(sending.about && { about: sending.about }),
});
