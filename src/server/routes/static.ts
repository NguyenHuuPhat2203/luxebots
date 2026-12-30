/** The web UI's own files: the page and its assets (the built `ui/dist`). */

import type { ServerResponse } from "node:http";
import path from "node:path";
import { isFile } from "../../std/compat.ts";
import { type HttpRoute, type Req, sendFile, sendPlain } from "../http.ts";

const DIST = path.resolve(import.meta.dirname, "..", "..", "..", "ui", "dist");

async function index(_: Req, res: ServerResponse): Promise<void> {
  sendFile(res, path.join(DIST, "index.html"));
}

async function assets(req: Req, res: ServerResponse): Promise<void> {
  const dir = path.join(DIST, "assets");
  const file = path.resolve(dir, req.path.slice("/assets/".length));
  if (!file.startsWith(dir + path.sep) || !isFile(file)) return sendPlain(res, 404, "Not Found");
  sendFile(res, file);
}

export function staticRoutes(): HttpRoute[] {
  return [
    [["GET"], /^\/$/, index],
    [["GET"], /^\/assets(?:\/.*)?$/s, assets],
  ];
}
