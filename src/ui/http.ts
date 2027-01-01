/** The HTTP plumbing the server and the editor endpoint share: the request, replies, files, SSE. */
import { readFileSync } from "node:fs";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { LOCAL, type User, type Users } from "../core/users.ts";
import { isAbort } from "../std/aio.ts";
import { errorText, type Json } from "../std/compat.ts";
import type { Via } from "./commands/part.ts";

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

/**
 * Personal install local-only gate: refuses any request proxied through a reverse proxy or tunnel
 * (`X-Forwarded-For` or `X-Forwarded-Host`, even when the proxy rewrites `Host` to `127.0.0.1`),
 * then enforces `OwnHostOnly` and `SameOrigin`.
 */
export function LocalOnly(next: Handler): Handler {
  const direct = OwnHostOnly(SameOrigin(next));
  return (req, res) => {
    if (
      req.headers["x-forwarded-for"] !== undefined ||
      req.headers["x-forwarded-host"] !== undefined
    ) {
      return sendJson(res, { error: "this route is local only" }, 403);
    }
    return direct(req, res);
  };
}

/** The ONLY 3 paths that `RemoteGate` may expose remotely when remote mobile access is enabled. */
const REMOTE_MOBILE_PATH = /^\/api\/mobile\/(?:pair\/finish|rpc|stream)$/;

function pathnameOf(url: string | undefined): string | null {
  const raw = url ?? "/";
  const q = raw.indexOf("?");
  const p = q < 0 ? raw : raw.slice(0, q);
  try {
    return decodeURIComponent(p);
  } catch {
    return null;
  }
}

/** Live remote-access policy checked on every request by `RemoteGate`. */
export type RemotePolicy = () => { readonly on: boolean; readonly origins: readonly string[] };

/**
 * Personal install gate: every path outside `/api/mobile/{pair/finish,rpc,stream}` ALWAYS runs
 * through `LocalOnly` (even when `policy().on === true`). For those 3 encrypted mobile endpoints,
 * when remote access is on, preserves requests without an `Origin` and same-origin loopback
 * requests, checks cross-origin requests against the explicit allowlist, sets CORS headers, and
 * answers `OPTIONS` preflight with 204. Fails closed to `LocalOnly` if `policy()` throws.
 */
export function RemoteGate(policy: RemotePolicy, next: Handler): Handler {
  const localOnly = LocalOnly(next);
  return (req, res) => {
    const pathname = pathnameOf(req.url);
    if (pathname === null || !REMOTE_MOBILE_PATH.test(pathname)) {
      return localOnly(req, res);
    }
    let current: ReturnType<RemotePolicy>;
    try {
      current = policy();
    } catch (e) {
      console.error(`luxebots: remote policy failed, failing closed: ${errorText(e)}`);
      return localOnly(req, res);
    }
    if (!current.on) return localOnly(req, res);
    const origin = req.headers.origin;
    if (origin === undefined) return next(req, res);
    const host = req.headers.host;
    if (
      host !== undefined &&
      OWN_HOST.test(host) &&
      netloc(origin).toLowerCase() === host.toLowerCase()
    ) {
      return next(req, res);
    }
    const allowed = current.origins.includes("*") || current.origins.includes(origin);
    if (!allowed) return sendJson(res, { error: "origin not allowed" }, 403);
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-methods", "POST, OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type");
    res.setHeader("access-control-max-age", "86400");
    res.setHeader("vary", "Origin");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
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
export type Route = readonly [methods: string[], pattern: RegExp, handler: RouteHandler];

/**
 * Company server: every one of `routes` needs a personal key: `Authorization: Bearer`
 * (where VS Code puts the `apiKey` of its model entry) or the web UI's cookie. A personal
 * install (`users` null) lets them all through as the owner.
 */
export function authed(users: Users | null, routes: readonly Route[]): Route[] {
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
export const REPO_HEADER = "x-luxebots-repo";

/**
 * The first of `routes` whose path and method match runs; a path with the wrong method is
 * a 405 (with `Allow`), a path none matches a 404. A `BadRequest` anywhere is a 400; any
 * other error is logged and answered with a 500.
 */
export function router(routes: readonly Route[]): Handler {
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

async function dispatch(routes: readonly Route[], req: Req, res: ServerResponse): Promise<void> {
  let partial: Route | null = null;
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

/** Synthetic in-process request inputs for `dispatchLocal`. */
export interface LocalRequest {
  readonly method: string;
  readonly url: string;
  readonly repo?: string;
  readonly body?: unknown;
  readonly via?: Via;
}

/** Captured in-process HTTP response returned by `dispatchLocal`. */
export interface LocalResponse {
  readonly status: number;
  readonly contentType: string;
  readonly body: Buffer;
}

class MemoryResponse {
  statusCode = 200;
  headersSent = false;
  private readonly headers = new Map<string, string>();
  private readonly chunks: Buffer[] = [];

  setHeader(name: string, value: string | number | readonly string[]): this {
    this.headers.set(name.toLowerCase(), Array.isArray(value) ? value.join(", ") : String(value));
    return this;
  }

  getHeader(name: string): string | undefined {
    return this.headers.get(name.toLowerCase());
  }

  writeHead(
    status: number,
    reasonOrHeaders?: string | Record<string, string | number | readonly string[]>,
    maybeHeaders?: Record<string, string | number | readonly string[]>,
  ): this {
    this.statusCode = status;
    this.headersSent = true;
    const bag = typeof reasonOrHeaders === "string" ? maybeHeaders : reasonOrHeaders;
    if (bag) {
      for (const [k, v] of Object.entries(bag)) this.setHeader(k, v);
    }
    return this;
  }

  write(chunk: Buffer | Uint8Array | string, encoding?: BufferEncoding): boolean {
    this.headersSent = true;
    this.chunks.push(
      Buffer.isBuffer(chunk)
        ? chunk
        : typeof chunk === "string"
          ? Buffer.from(chunk, encoding ?? "utf-8")
          : Buffer.from(chunk),
    );
    return true;
  }

  end(
    chunk?: Buffer | Uint8Array | string | (() => void),
    encoding?: BufferEncoding | (() => void),
  ): this {
    this.headersSent = true;
    if (chunk !== undefined && typeof chunk !== "function") {
      this.write(chunk, typeof encoding === "string" ? encoding : undefined);
    }
    return this;
  }

  result(): LocalResponse {
    return {
      status: this.statusCode,
      contentType: this.headers.get("content-type") ?? "",
      body: Buffer.concat(this.chunks),
    };
  }
}

/** Dispatches a synthetic request directly against `routes` in-process without opening a socket. */
export async function dispatchLocal(
  routes: readonly Route[],
  input: LocalRequest,
): Promise<LocalResponse> {
  const headers: IncomingHttpHeaders = { host: "127.0.0.1" };
  if (input.repo !== undefined) {
    headers[REPO_HEADER] = encodeURIComponent(input.repo);
  }
  const raw = {
    method: input.method,
    url: input.url,
    headers,
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as IncomingMessage;
  const req = new Req(raw, { hasBody: input.body !== undefined, value: input.body });
  req.user = LOCAL;
  req.via = input.via;
  const res = new MemoryResponse();
  try {
    await dispatch(routes, req, res as unknown as ServerResponse);
  } catch (e) {
    if (e instanceof BadRequest) {
      sendJson(res as unknown as ServerResponse, { error: e.message }, 400);
    } else {
      console.error(e);
      if (res.headersSent) res.end();
      else sendPlain(res as unknown as ServerResponse, 500, "Internal Server Error");
    }
  }
  return res.result();
}

/** The request as a handler sees it. */
export class Req {
  readonly raw: IncomingMessage;
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  params: Record<string, string> = {};
  user: User = LOCAL;
  via?: Via;
  private readonly syntheticBody?: { readonly hasBody: boolean; readonly value: unknown };

  constructor(
    raw: IncomingMessage,
    syntheticBody?: { readonly hasBody: boolean; readonly value: unknown },
  ) {
    this.raw = raw;
    this.syntheticBody = syntheticBody;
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
    if (this.syntheticBody !== undefined) {
      if (!this.syntheticBody.hasBody) throw new BadRequest("the body is not valid JSON");
      const value = this.syntheticBody.value;
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw new BadRequest("the body must be a JSON object");
      }
      return value as Json;
    }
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
