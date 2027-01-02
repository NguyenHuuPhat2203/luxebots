import { once } from "node:events";
import { createReadStream, statSync } from "node:fs";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { pipeline, Writable } from "node:stream";
import { LOCAL_USER, type User } from "../core/users.ts";
import { isAbort } from "../std/aio.ts";
import { errorText } from "../std/errors.ts";
import type { Json } from "../std/values.ts";
import type { Via } from "./commands/part.ts";
import { MAX_ATTACHMENTS, MAX_PDF_BYTES } from "./images.ts";

type Handler = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;

export class BadRequest extends Error {}

class BodyTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`the body is larger than ${maxBytes} bytes`);
  }
}

const MEBIBYTE_BYTES: number = 1024 * 1024;
const BASE64_GROWTH: number = 4 / 3;
const DEFAULT_BODY_MAX_BYTES: number = MEBIBYTE_BYTES;
const MESSAGE_BODY_MAX_BYTES: number =
  Math.ceil(MAX_ATTACHMENTS * MAX_PDF_BYTES * BASE64_GROWTH) + DEFAULT_BODY_MAX_BYTES;

interface BodyLimit {
  readonly path: RegExp;
  readonly maxBytes: number;
}

const BODY_LIMITS: readonly BodyLimit[] = [
  { path: /^\/api\/lobby$/, maxBytes: MESSAGE_BODY_MAX_BYTES },
  { path: /^\/v1\/chat\/completions$/, maxBytes: 256 * MEBIBYTE_BYTES },
  { path: /^\/api\/canvas\/[0-9]+$/, maxBytes: 32 * MEBIBYTE_BYTES },
  { path: /^\/api\/code\/file$/, maxBytes: 8 * MEBIBYTE_BYTES },
];

function bodyMaxBytesOf(requestPath: string): number {
  return (
    BODY_LIMITS.find((limit) => limit.path.test(requestPath))?.maxBytes ?? DEFAULT_BODY_MAX_BYTES
  );
}

export function decodedOrAsSent(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function netloc(url: string): string {
  return /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?\/\/([^/?#]*)/.exec(url)?.[1] ?? "";
}

const PRIVATE_ANSWER_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

const UNFRAMED_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export function sendJson(
  response: ServerResponse,
  body: unknown,
  status: number = 200,
  headers: Json = {},
): void {
  const data: Buffer = Buffer.from(JSON.stringify(body));
  response.writeHead(status, {
    ...PRIVATE_ANSWER_HEADERS,
    "content-type": "application/json",
    "content-length": data.length,
    ...headers,
  });
  response.end(data);
}

export function sendPlain(
  response: ServerResponse,
  status: number,
  body: string,
  headers: Json = {},
): void {
  response.writeHead(status, {
    ...PRIVATE_ANSWER_HEADERS,
    "content-type": "text/plain; charset=utf-8",
    ...headers,
  });
  response.end(body);
}

const READ_METHODS: readonly string[] = ["GET", "HEAD", "OPTIONS"];

export function isReadMethod(method: string): boolean {
  return READ_METHODS.includes(method);
}

const GUARDED_PATH: RegExp = /^\/(?:api|v1)\//;
const FOREIGN_FETCH_SITES: readonly string[] = ["cross-site", "same-site"];

function pathOf(url: string): string {
  const queryStart: number = url.indexOf("?");
  return decodedOrAsSent(queryStart < 0 ? url : url.slice(0, queryStart));
}

function isCausedByAnotherSite(request: IncomingMessage): boolean {
  const site: string = String(request.headers["sec-fetch-site"] ?? "");
  return FOREIGN_FETCH_SITES.includes(site) && GUARDED_PATH.test(pathOf(request.url ?? "/"));
}

function isCrossOrigin(request: IncomingMessage): boolean {
  if (isReadMethod(request.method ?? "GET")) return false;
  const origin: string | undefined = request.headers.origin;
  return origin !== undefined && netloc(origin) !== request.headers.host;
}

export function SameOrigin(next: Handler): Handler {
  return (request: IncomingMessage, response: ServerResponse): void | Promise<void> => {
    if (isCausedByAnotherSite(request) || isCrossOrigin(request)) {
      return sendJson(response, { error: "cross-origin request refused" }, 403);
    }
    return next(request, response);
  };
}

const OWN_HOST: RegExp = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;

export function OwnHostOnly(next: Handler): Handler {
  return (request: IncomingMessage, response: ServerResponse): void | Promise<void> => {
    const host: string | undefined = request.headers.host;
    if (host === undefined || !OWN_HOST.test(host)) {
      return sendJson(response, { error: "this server answers only its own address" }, 403);
    }
    return next(request, response);
  };
}

export function LocalOnly(next: Handler): Handler {
  const direct: Handler = OwnHostOnly(SameOrigin(next));
  return (request: IncomingMessage, response: ServerResponse): void | Promise<void> => {
    if (
      request.headers["x-forwarded-for"] !== undefined ||
      request.headers["x-forwarded-host"] !== undefined
    ) {
      return sendJson(response, { error: "this route is local only" }, 403);
    }
    return direct(request, response);
  };
}

const REMOTE_MOBILE_PATH: RegExp = /^\/api\/mobile\/(?:pair\/finish|rpc|stream)$/;

function strictPathname(url: string | undefined): string | null {
  const raw: string = url ?? "/";
  const queryStart: number = raw.indexOf("?");
  const pathname: string = queryStart < 0 ? raw : raw.slice(0, queryStart);
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

export type RemotePolicy = () => { readonly on: boolean; readonly origins: readonly string[] };

function isSameOriginLoopback(request: IncomingMessage, origin: string): boolean {
  const host: string | undefined = request.headers.host;
  return (
    host !== undefined && OWN_HOST.test(host) && netloc(origin).toLowerCase() === host.toLowerCase()
  );
}

function setMobileCorsHeaders(response: ServerResponse, origin: string): void {
  response.setHeader("access-control-allow-origin", origin);
  response.setHeader("access-control-allow-methods", "POST, OPTIONS");
  response.setHeader("access-control-allow-headers", "content-type");
  response.setHeader("access-control-max-age", "86400");
  response.setHeader("vary", "Origin");
}

function readRemotePolicy(policy: RemotePolicy): ReturnType<RemotePolicy> | null {
  try {
    return policy();
  } catch (error) {
    console.error(`luxebots: remote policy failed, failing closed: ${errorText(error)}`);
    return null;
  }
}

export function RemoteGate(policy: RemotePolicy, next: Handler): Handler {
  const localOnly: Handler = LocalOnly(next);
  return (request: IncomingMessage, response: ServerResponse): void | Promise<void> => {
    const pathname: string | null = strictPathname(request.url);
    if (pathname === null || !REMOTE_MOBILE_PATH.test(pathname)) {
      return localOnly(request, response);
    }
    const current = readRemotePolicy(policy);
    if (current === null || !current.on) return localOnly(request, response);
    const origin: string | undefined = request.headers.origin;
    if (origin === undefined || isSameOriginLoopback(request, origin)) {
      return next(request, response);
    }
    if (!current.origins.includes("*") && !current.origins.includes(origin)) {
      return sendJson(response, { error: "origin not allowed" }, 403);
    }
    setMobileCorsHeaders(response, origin);
    if (request.method === "OPTIONS") {
      response.writeHead(204);
      response.end();
      return;
    }
    return next(request, response);
  };
}

export function field(body: Json, name: string): string {
  const value: unknown = body[name];
  return typeof value === "string" ? value : "";
}

export const COOKIE: string = "luxebots_key";

export type RouteHandler = (request: Req, response: ServerResponse) => Promise<void>;

export type HttpRoute = readonly [methods: string[], pattern: RegExp, handler: RouteHandler];

const BEARER: string = "Bearer ";

function sentKey(request: Req): string {
  const header: string = request.header("authorization");
  const bearer: string = header.startsWith(BEARER) ? header.slice(BEARER.length) : header;
  return bearer.trim() || request.cookie(COOKIE);
}

const keyChecks: WeakMap<ServerResponse, () => boolean> = new WeakMap();

function isStillAllowed(response: ServerResponse): boolean {
  try {
    return keyChecks.get(response)?.() ?? true;
  } catch (error) {
    console.error(error);
    return false;
  }
}

export interface Keyholders {
  userOfKey(key: string): User | null;
}

export interface Door {
  readonly keyholders: Keyholders;
  readonly refusal: string;
}

export function authed({ keyholders, refusal }: Door, routes: readonly HttpRoute[]): HttpRoute[] {
  const guard =
    (handler: RouteHandler): RouteHandler =>
    async (request: Req, response: ServerResponse): Promise<void> => {
      const key: string = sentKey(request);
      const user: User | null = keyholders.userOfKey(key);
      if (user === null) return sendJson(response, { error: refusal }, 401);
      request.user = user;
      keyChecks.set(response, () => keyholders.userOfKey(key)?.name === user.name);
      return handler(request, response);
    };
  return routes.map(
    ([methods, pattern, handler]: HttpRoute): HttpRoute => [methods, pattern, guard(handler)],
  );
}

export function adminOnly(handler: RouteHandler): RouteHandler {
  return async (request: Req, response: ServerResponse): Promise<void> => {
    if (request.user.admin) return handler(request, response);
    sendJson(response, { error: "this is for the server's admin" }, 403);
  };
}

export const PROJECT_HEADER: string = "x-luxebots-repo";
export const PROJECT_QUERY: string = "repo";

export function projectNamedBy(request: Req): string {
  const sent: string = request.header(PROJECT_HEADER);
  return sent === "" ? (request.query.get(PROJECT_QUERY) ?? "") : decodedOrAsSent(sent);
}

function sendFailure(response: ServerResponse, error: unknown): void {
  if (error instanceof BadRequest) sendJson(response, { error: error.message }, 400);
  else if (error instanceof BodyTooLargeError) sendJson(response, { error: error.message }, 413);
  else {
    console.error(error);
    if (response.headersSent) response.end();
    else sendPlain(response, 500, "Internal Server Error");
  }
}

export function router(routes: readonly HttpRoute[]): Handler {
  return async (raw: IncomingMessage, response: ServerResponse): Promise<void> => {
    for (const [name, value] of Object.entries(UNFRAMED_HEADERS)) response.setHeader(name, value);
    try {
      await dispatch(routes, new Req(raw), response);
    } catch (error) {
      sendFailure(response, error);
    }
  };
}

function allows(methods: readonly string[], method: string): boolean {
  return methods.includes(method) || (method === "HEAD" && methods.includes("GET"));
}

async function dispatch(
  routes: readonly HttpRoute[],
  request: Req,
  response: ServerResponse,
): Promise<void> {
  let allowedElsewhere: string[] | null = null;
  for (const [methods, pattern, handler] of routes) {
    const match: RegExpExecArray | null = pattern.exec(request.path);
    if (match === null) continue;
    if (allows(methods, request.method)) {
      request.params = { ...match.groups };
      return handler(request, response);
    }
    allowedElsewhere ??= methods;
  }
  if (allowedElsewhere === null) return sendPlain(response, 404, "Not Found");
  const allow: string[] = allowedElsewhere.includes("GET")
    ? [...allowedElsewhere, "HEAD"]
    : allowedElsewhere;
  sendPlain(response, 405, "Method Not Allowed", { allow: allow.join(", ") });
}

export interface LocalRequest {
  readonly method: string;
  readonly url: string;
  readonly repo?: string;
  readonly body?: unknown;
  readonly via?: Via;
}

export interface LocalResponse {
  readonly status: number;
  readonly contentType: string;
  readonly body: Buffer;
}

function chunkToBuffer(chunk: Buffer | Uint8Array | string, encoding: BufferEncoding): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (typeof chunk === "string") return Buffer.from(chunk, encoding);
  return Buffer.from(chunk);
}

class MemoryResponse extends Writable {
  statusCode: number = 200;
  headersSent: boolean = false;
  private readonly storedHeaders = new Map<string, string>();
  private readonly chunks: Buffer[] = [];

  setHeader(name: string, value: string | number | readonly string[]): this {
    this.storedHeaders.set(
      name.toLowerCase(),
      Array.isArray(value) ? value.join(", ") : String(value),
    );
    return this;
  }

  getHeader(name: string): string | undefined {
    return this.storedHeaders.get(name.toLowerCase());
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
      for (const [key, value] of Object.entries(bag)) this.setHeader(key, value);
    }
    return this;
  }

  override _write(
    chunk: Buffer | Uint8Array | string,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.headersSent = true;
    const bytes: Buffer = chunkToBuffer(chunk, encoding);
    this.chunks.push(bytes);
    callback();
  }

  result(): LocalResponse {
    return {
      status: this.statusCode,
      contentType: this.storedHeaders.get("content-type") ?? "",
      body: Buffer.concat(this.chunks),
    };
  }
}

export async function dispatchLocal(
  routes: readonly HttpRoute[],
  input: LocalRequest,
): Promise<LocalResponse> {
  const headers: IncomingHttpHeaders = { host: "127.0.0.1" };
  if (input.repo !== undefined) {
    headers[PROJECT_HEADER] = encodeURIComponent(input.repo);
  }
  const raw = {
    method: input.method,
    url: input.url,
    headers,
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as IncomingMessage;
  const request: Req = new Req(raw, { hasBody: input.body !== undefined, value: input.body });
  request.user = LOCAL_USER;
  request.via = input.via;
  const response: MemoryResponse = new MemoryResponse();
  const done: Promise<unknown> = once(response, "finish");
  try {
    await dispatch(routes, request, response as unknown as ServerResponse);
  } catch (error) {
    sendFailure(response as unknown as ServerResponse, error);
  }
  if (!response.writableFinished) await done;
  return response.result();
}

const LOOPBACK_ADDRESSES: readonly string[] = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];

interface PreloadedBody {
  readonly hasBody: boolean;
  readonly value: unknown;
}

export class Req {
  readonly raw: IncomingMessage;
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  params: Record<string, string> = {};
  user: User = LOCAL_USER;
  via?: Via;
  private readonly preloaded: PreloadedBody | undefined;

  constructor(raw: IncomingMessage, preloaded?: PreloadedBody) {
    this.raw = raw;
    this.preloaded = preloaded;
    this.method = raw.method ?? "GET";
    const url: string = raw.url ?? "/";
    const queryStart: number = url.indexOf("?");
    this.path = pathOf(url);
    this.query = new URLSearchParams(queryStart < 0 ? "" : url.slice(queryStart + 1));
  }

  get headers(): IncomingHttpHeaders {
    return this.raw.headers;
  }

  header(name: string): string {
    const value: string | string[] | undefined = this.raw.headers[name];
    return (Array.isArray(value) ? value[0] : value) ?? "";
  }

  cookie(name: string): string {
    for (const part of this.header("cookie").split(";")) {
      const equals: number = part.indexOf("=");
      if (equals >= 0 && part.slice(0, equals).trim() === name) {
        const value: string = part.slice(equals + 1).trim();
        return value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
      }
    }
    return "";
  }

  get scheme(): string {
    if ("encrypted" in this.raw.socket && this.raw.socket.encrypted) return "https";
    const peer: string = this.raw.socket.remoteAddress ?? "";
    const forwarded: string = this.header("x-forwarded-proto").split(",")[0].trim();
    return LOOPBACK_ADDRESSES.includes(peer) && forwarded ? forwarded : "http";
  }

  private async body(maxBytes: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let size: number = 0;
    for await (const chunk of this.raw as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size <= maxBytes) chunks.push(chunk);
      else chunks.length = 0;
    }
    if (size > maxBytes) throw new BodyTooLargeError(maxBytes);
    return Buffer.concat(chunks);
  }

  async json(): Promise<Json> {
    if (this.preloaded !== undefined) {
      const value: unknown = this.preloaded.hasBody ? this.preloaded.value : {};
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw new BadRequest("the body must be a JSON object");
      }
      return value as Json;
    }
    const bytes: Buffer = await this.body(bodyMaxBytesOf(this.path));
    let body: unknown;
    try {
      body = JSON.parse(bytes.toString("utf-8"));
    } catch {
      throw new BadRequest("the body is not valid JSON");
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      throw new BadRequest("the body must be a JSON object");
    }
    return body as Json;
  }
}

export const CONTENT_TYPES: Readonly<Record<string, string>> = {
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

function reportBrokenSend(error: NodeJS.ErrnoException | null): void {
  if (error && error.code !== "ERR_STREAM_PREMATURE_CLOSE") console.error(error);
}

export function sendFile(
  response: ServerResponse,
  file: string,
  headers: Record<string, string> = {},
): void {
  const size: number = statSync(file).size;
  const policy: string = [headers["content-security-policy"], "frame-ancestors 'self'"]
    .filter(Boolean)
    .join("; ");
  response.writeHead(200, {
    ...headers,
    "content-security-policy": policy,
    "x-frame-options": "SAMEORIGIN",
    "x-content-type-options": "nosniff",
    "content-type": CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    "content-length": size,
  });
  pipeline(createReadStream(file), response, reportBrokenSend);
}

export const SANDBOXED_CSP: string =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https: blob:;" +
  " style-src 'unsafe-inline' https:; img-src https: data: blob:; font-src https: data:; media-src data: blob:;" +
  " worker-src blob:";

const SSE_PING_MS: number = 15_000;

export async function sse(
  response: ServerResponse,
  generate: (signal: AbortSignal) => AsyncGenerator<string, void, undefined>,
  separator: string = "\r\n",
): Promise<void> {
  const gone: AbortController = new AbortController();
  response.on("close", () => gone.abort());
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  response.flushHeaders();
  const ping: NodeJS.Timeout = setInterval(() => {
    if (isStillAllowed(response)) response.write(`: ping${separator}${separator}`);
    else response.destroy();
  }, SSE_PING_MS);
  ping.unref();
  try {
    for await (const data of generate(gone.signal)) {
      if (gone.signal.aborted) break;
      if (!response.write(`data: ${data}${separator}${separator}`)) {
        await once(response, "drain", { signal: gone.signal });
      }
    }
  } catch (error) {
    if (!isAbort(error)) throw error;
  } finally {
    clearInterval(ping);
    response.end();
  }
}
