/** What the Canvas reads: the project's figures, and each one's bytes; and the human's own version of one, put after them. */
import type { ServerResponse } from "node:http";
import type { CanvasBody } from "../../core/wire.ts";
import { BadRequest, type HttpRoute, type Req, sendFile, sendJson } from "../http.ts";
import type { Server } from "../projects.ts";

/**
 * An agent wrote it, so it never acts as this page: opened by itself or in a frame it has an origin of its own
 * (`sandbox`), and its scripts call no server, this one least of all. A chart library and pictures from the web load.
 */
export const SANDBOXED_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https: blob:;" +
  " style-src 'unsafe-inline' https:; img-src https: data: blob:; font-src https: data:; media-src data: blob:;" +
  " worker-src blob:";

export function canvasRoutes(s: Pick<Server, "projects">): HttpRoute[] {
  async function figures(req: Req, res: ServerResponse): Promise<void> {
    const body: CanvasBody = { figures: s.projects.of(req).canvas.list() };
    sendJson(res, body);
  }

  async function figure(req: Req, res: ServerResponse): Promise<void> {
    const file = s.projects.of(req).canvas.path(req.params.name);
    if (file === null) return sendJson(res, { error: "no such figure" }, 404);
    sendFile(res, file, {
      "cache-control": "private, max-age=31536000, immutable", // named by its hash
      "x-content-type-options": "nosniff",
      ...(/\.(svg|html)$/.test(file) ? { "content-security-policy": SANDBOXED_CSP } : {}),
    });
  }

  async function remove(req: Req, res: ServerResponse): Promise<void> {
    if (!s.projects.of(req).canvas.remove(Number(req.params.id)))
      return sendJson(res, { error: "no such figure" }, 404);
    sendJson(res, { ok: true });
  }

  async function change(req: Req, res: ServerResponse): Promise<void> {
    const made = s.projects.of(req).canvas.change(Number(req.params.id), await req.json());
    if (made === null) return sendJson(res, { error: "no such figure" }, 404);
    if (typeof made === "string") throw new BadRequest(made);
    sendJson(res, made);
  }

  return [
    [["GET"], /^\/api\/canvas$/, figures],
    [["GET"], /^\/api\/canvas\/(?<name>[0-9a-f]+\.[a-z]+)$/, figure],
    [["DELETE"], /^\/api\/canvas\/(?<id>[0-9]+)$/, remove],
    [["POST"], /^\/api\/canvas\/(?<id>[0-9]+)$/, change],
  ];
}
