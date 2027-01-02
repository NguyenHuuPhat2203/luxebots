import { readdir, readFile, stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { CONTENT_TYPES, type HttpRoute, type Req, sendPlain } from "../http.ts";

const BUILT_PAGE: string = path.resolve(import.meta.dirname, "..", "..", "..", "ui", "dist");
const HASHED_ASSET_CACHE_CONTROL: string = "public, max-age=31536000, immutable";
const PAGE_CACHE_CONTROL: string = "no-cache";
const PAGE_POLICY: string = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://cdn.plot.ly",
  "worker-src 'self' blob:",
  "frame-src 'self' http://localhost:* http://127.0.0.1:* https://localhost:* https://127.0.0.1:*",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

interface KeptFile {
  readonly modifiedMs: number;
  readonly data: Buffer;
}

interface StaticFile {
  readonly file: string;
  readonly cacheControl: string;
  readonly headers?: Readonly<Record<string, string>>;
}

function sendNotFound(response: ServerResponse): void {
  sendPlain(response, 404, "Not Found");
}

class BuiltFiles {
  private readonly kept: Map<string, KeptFile> = new Map();

  async send(response: ServerResponse, { file, cacheControl, headers }: StaticFile): Promise<void> {
    const data = await this.read(file);
    if (data === null) return sendNotFound(response);
    response.writeHead(200, {
      ...headers,
      "cache-control": cacheControl,
      "content-type": CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
      "content-length": data.length,
    });
    response.end(data);
  }

  private async read(file: string): Promise<Buffer | null> {
    const found = await stat(file).catch(() => null);
    if (found === null || !found.isFile()) return null;
    const kept = this.kept.get(file);
    if (kept?.modifiedMs === found.mtimeMs) return kept.data;
    const data = await readFile(file);
    this.kept.set(file, { modifiedMs: found.mtimeMs, data });
    return data;
  }
}

export function staticRoutes(folder: string = BUILT_PAGE): HttpRoute[] {
  const files = new BuiltFiles();
  const assetsFolder = path.join(folder, "assets");
  let listed: ReadonlySet<string> = new Set();

  async function isAsset(name: string): Promise<boolean> {
    if (listed.has(name)) return true;
    const entries = await readdir(assetsFolder, { recursive: true, withFileTypes: true }).catch(
      () => [],
    );
    listed = new Set(
      entries
        .filter((entry) => entry.isFile())
        .map((entry) =>
          path
            .relative(assetsFolder, path.join(entry.parentPath, entry.name))
            .replaceAll(path.sep, "/"),
        ),
    );
    return listed.has(name);
  }

  async function index(_request: Req, response: ServerResponse): Promise<void> {
    await files.send(response, {
      file: path.join(folder, "index.html"),
      cacheControl: PAGE_CACHE_CONTROL,
      headers: { "content-security-policy": PAGE_POLICY },
    });
  }

  async function asset(request: Req, response: ServerResponse): Promise<void> {
    const name = request.path.slice("/assets/".length);
    if (!(await isAsset(name))) return sendNotFound(response);
    const file = path.join(assetsFolder, name);
    await files.send(response, { file, cacheControl: HASHED_ASSET_CACHE_CONTROL });
  }

  return [
    [["GET"], /^\/$/, index],
    [["GET"], /^\/assets(?:\/.*)?$/s, asset],
  ];
}
