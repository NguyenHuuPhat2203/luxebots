/** The HTTP plumbing the server and the editor endpoint share: the request, replies, files, SSE. */
import { readFileSync } from "node:fs";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { LOCAL, type User, type Users } from "../core/users.ts";
import { isAbort } from "../std/aio.ts";
import type { Json } from "../std/compat.ts";

type Handler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

/** The request's body is not what the route reads: the server answers 400 with the message. */
export class BadRequest extends Error {}

/** The host (and port) a URL names: `urlsplit(url).netloc`. */
function netloc(url: string): string {
  return /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?\/\/([^/?#]*)/.exec(url)?.[1] ?? "";
}

export function sendJson(
  res: ServerResponse,
  body: unknown,
  status = 200,
  headers: Json = {},
): void {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": data.length,
    ...headers,
  });
  res.end(data);
}

export function sendPlain(
  res: ServerResponse,
  status: number,
  body: string,
  headers: Json = {},
): void {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...headers });
  res.end(body);
}

/**
 * Refuses a write that a page of another site sends from the user's browser (the
 * server listens on this machine, where any open tab can reach it): a browser names the
 * sending page in `Origin`, and here that must be the host the request was sent to.
 * Editors and scripts send no `Origin` and pass.
 */
export function SameOrigin(next: Handler): Handler {
  return (req, res) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method ?? "GET")) {
      const origin = req.headers.origin;
      if (origin !== undefined && netloc(origin) !== req.headers.host) {
        return sendJson(res, { error: "cross-origin request refused" }, 403);
      }
    }
    return next(req, res);
  };
}

const OWN_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;

/**
 * Personal install: answers only a request sent to this machine's own address. A page of
 * another site whose DNS name is switched to 127.0.0.1 (DNS rebinding) is same-origin with
 * itself and would reach every route as the owner, so any request, a GET too, whose `Host`
 * names anything else (or is missing) is refused.
 */
export function OwnHostOnly(next: Handler): Handler {
  return (req, res) => {
    const host = req.headers.host;
    if (host === undefined || !OWN_HOST.test(host)) {
      return sendJson(res, { error: "this server answers only its own address" }, 403);
    }
    return next(req, res);
  };
}

/** A string field of a request body; "" when it is missing or anything else. */
export function field(body: Json, name: string): string {
  const v = body[name];
  return typeof v === "string" ? v : "";
}

/** The cookie that carries the web UI's personal key (company server). */
export const COOKIE = "luxebots_key";

export type RouteHandler = (req: Req, res: ServerResponse) => Promise<void>;

/** One endpoint: the methods it answers, the path it matches (named groups become `req.params`), what it does. */
export type HttpRoute = readonly [methods: string[], pattern: RegExp, handler: RouteHandler];

/**
 * Company server: every one of `routes` needs a personal key: `Authorization: Bearer`
 * (where VS Code puts the `apiKey` of its model entry) or the web UI's cookie. A personal
 * install (`users` null) lets them all through as the owner.
 */
export function authed(users: Users | null, routes: readonly HttpRoute[]): HttpRoute[] {
  const guard =
    (handler: RouteHandler): RouteHandler =>
    async (req, res) => {
      const header = req.header("authorization");
      const sent = (header.startsWith("Bearer ") ? header.slice(7) : header).trim();
      const key = sent || req.cookie(COOKIE);
      const user = users ? users.who(key) : LOCAL;
      if (user === null) return sendJson(res, { error: "luxebots: unknown key" }, 401);
      req.user = user;
      return handler(req, res);
    };
  return routes.map(([methods, pattern, handler]) => [methods, pattern, guard(handler)]);
}

/** A route for the server's admin alone (on a personal install the owner is one): any other user gets a 403. */
export function adminOnly(handler: RouteHandler): RouteHandler {
  return async (req, res) => {
    if (req.user.admin) return handler(req, res);
    sendJson(res, { error: "this is for the server's admin" }, 403);
  };
}

/** The header a terminal chat names its folder in (percent-encoded: a header holds no other than Latin-1). */
export const PROJECT_HEADER = "x-luxebots-repo";

/**
 * The first of `routes` whose path and method match runs; a path with the wrong method is
 * a 405 (with `Allow`), a path none matches a 404. A `BadRequest` anywhere is a 400; any
 * other error is logged and answered with a 500.
 */
export function router(routes: readonly HttpRoute[]): Handler {
  return async (raw, res) => {
    try {
      await dispatch(routes, new Req(raw), res);
    } catch (e) {
      if (e instanceof BadRequest) return sendJson(res, { error: e.message }, 400);
      console.error(e);
      if (res.headersSent) res.end();
      else sendPlain(res, 500, "Internal Server Error");
    }
  };
}

async function dispatch(
  routes: readonly HttpRoute[],
  req: Req,
  res: ServerResponse,
): Promise<void> {
  let partial: HttpRoute | null = null;
  for (const route of routes) {
    const m = route[1].exec(req.path);
    if (m === null) continue;
    if (route[0].includes(req.method) || (req.method === "HEAD" && route[0].includes("GET"))) {
      req.params = { ...m.groups };
      return route[2](req, res);
    }
    partial ??= route;
  }
  if (partial) {
    const allow = partial[0].includes("GET") ? [...partial[0], "HEAD"] : partial[0];
    return sendPlain(res, 405, "Method Not Allowed", { allow: allow.join(", ") });
  }
  sendPlain(res, 404, "Not Found");
}

/** The request as a handler sees it. */
export class Req {
  readonly raw: IncomingMessage;
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  params: Record<string, string> = {};
  user: User = LOCAL;

  constructor(raw: IncomingMessage) {
    this.raw = raw;
    this.method = raw.method ?? "GET";
    const url = raw.url ?? "/";
    const q = url.indexOf("?");
    const p = q < 0 ? url : url.slice(0, q);
    this.query = new URLSearchParams(q < 0 ? "" : url.slice(q + 1));
    try {
      this.path = decodeURIComponent(p);
    } catch {
      this.path = p;
    }
  }

  get headers(): IncomingHttpHeaders {
    return this.raw.headers;
  }

  header(name: string): string {
    const v = this.raw.headers[name];
    return (Array.isArray(v) ? v[0] : v) ?? "";
  }

  cookie(name: string): string {
    for (const part of this.header("cookie").split(";")) {
      const i = part.indexOf("=");
      if (i >= 0 && part.slice(0, i).trim() === name) {
        const v = part.slice(i + 1).trim();
        return v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v;
      }
    }
    return "";
  }

  /** `http` or `https`; a proxy on this machine says which in `X-Forwarded-Proto`. */
  get scheme(): string {
    if ("encrypted" in this.raw.socket && this.raw.socket.encrypted) return "https";
    const peer = this.raw.socket.remoteAddress ?? "";
    const forwarded = this.header("x-forwarded-proto").split(",")[0].trim();
    return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer) && forwarded
      ? forwarded
      : "http";
  }

  /** The body as a JSON object; anything else is a `BadRequest`. */
  async json(): Promise<Json> {
    const chunks: Buffer[] = [];
    for await (const c of this.raw) chunks.push(c as Buffer);
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
    } catch {
      throw new BadRequest("the body is not valid JSON");
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      throw new BadRequest("the body must be a JSON object");
    }
    return body as Json;
  }
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".pdf": "application/pdf",
};

export function sendFile(
  res: ServerResponse,
  file: string,
  headers: Record<string, string> = {},
): void {
  const data = readFileSync(file);
  res.writeHead(200, {
    ...headers,
    "content-type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    "content-length": data.length,
  });
  res.end(data);
}

/**
 * A server-sent-events response. `gen(signal)` yields the `data:` payloads; `signal` aborts
 * when the client goes away (Stop), so a generator waiting on something ends at once.
 */
export async function sse(
  res: ServerResponse,
  gen: (signal: AbortSignal) => AsyncGenerator<string, void, undefined>,
  sep = "\r\n",
): Promise<void> {
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.flushHeaders();
  const ping = setInterval(() => res.write(`: ping${sep}${sep}`), 15000);
  ping.unref();
  try {
    // ponytail: no backpressure on a slow reader; wait for `drain` if a client ever lags
    for await (const data of gen(gone.signal)) {
      if (gone.signal.aborted) break;
      res.write(`data: ${data}${sep}${sep}`);
    }
  } catch (e) {
    if (!isAbort(e)) throw e;
  } finally {
    clearInterval(ping);
    res.end();
  }
}
