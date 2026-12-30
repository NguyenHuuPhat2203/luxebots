import { readFile, stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { CONTENT_TYPES, type HttpRoute, type Req, sendPlain } from "../http.ts";

const BUILT_PAGE: string = path.resolve(import.meta.dirname, "..", "..", "..", "ui", "dist");
const HASHED_ASSET_CACHE_CONTROL: string = "public, max-age=31536000, immutable";
const PAGE_CACHE_CONTROL: string = "no-cache";

interface KeptFile {
  readonly modifiedMs: number;
  readonly data: Buffer;
}

interface StaticFile {
  readonly file: string;
  readonly cacheControl: string;
}

function sendNotFound(response: ServerResponse): void {
  sendPlain(response, 404, "Not Found");
}

class BuiltFiles {
  private readonly kept: Map<string, KeptFile> = new Map();

  async send(response: ServerResponse, { file, cacheControl }: StaticFile): Promise<void> {
    const data = await this.read(file);
    if (data === null) return sendNotFound(response);
    response.writeHead(200, {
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

  async function index(_request: Req, response: ServerResponse): Promise<void> {
    await files.send(response, {
      file: path.join(folder, "index.html"),
      cacheControl: PAGE_CACHE_CONTROL,
    });
  }

  async function asset(request: Req, response: ServerResponse): Promise<void> {
    const file = path.resolve(assetsFolder, request.path.slice("/assets/".length));
    if (!file.startsWith(assetsFolder + path.sep)) return sendNotFound(response);
    await files.send(response, { file, cacheControl: HASHED_ASSET_CACHE_CONTROL });
  }

  return [
    [["GET"], /^\/$/, index],
    [["GET"], /^\/assets(?:\/.*)?$/s, asset],
  ];
}
