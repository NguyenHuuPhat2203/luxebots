// How the page talks to the server: pure, no React, so the transcript's history load (feed.ts) and node's tests use it too.

/** A request init that sends `body` as JSON with `method`. */
export const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** What a request came to: its JSON body, or why it has none: the server's `error`, else `error <status>`, else that
 *  the server did not answer (`status` 0). `status` lets a caller act on 401, 403 or 404. */
export type Called<T> = { ok: true; body: T } | { ok: false; error: string; status: number };

/** The one way the page talks to the server (the SSE stream and the SVG assets apart): it never throws, and a refusal,
 *  a plain-text 500 and a dead server all come back as `{ ok: false, error, status }` for the caller to show or act on.
 *  `T` is the body the route promises; `get` is the fetch to use (a test's). */
export async function call<T = Record<string, unknown>>(
  url: string,
  init?: RequestInit,
  get: typeof fetch = fetch,
): Promise<Called<T>> {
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
  }
}

/** POST `body` as JSON. */
export const post = <T = Record<string, unknown>>(url: string, body: unknown) =>
  call<T>(url, jsonInit("POST", body));

/** How a line reaches a chat whose developer works: `steer` goes into the running turn (it starts one when none runs),
 *  `follow_up` waits for the turn to end. `id` is the client's own: `delivered` and the transcript's line name it. */
export type Sending = { kind?: "steer" | "follow_up"; id?: string };

/** The body of POST /api/lobby: a line typed in `chat`, the model and effort picked, and its images (`name` stays in the browser). */
export const lobbyBody = (
  text: string,
  chat: string,
  pick: { model: string; effort: string },
  images: readonly { media_type: string; data: string }[] = [],
  sending: Sending = {},
) => ({
  text,
  chat,
  ...pick,
  ...(images.length && { images: images.map((i) => ({ media_type: i.media_type, data: i.data })) }),
  ...(sending.kind && { kind: sending.kind }),
  ...(sending.id && { id: sending.id }),
});
