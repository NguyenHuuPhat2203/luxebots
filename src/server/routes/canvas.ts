import type { ServerResponse } from "node:http";
import type { CanvasBody } from "../../core/wire.ts";
import { BadRequest, type HttpRoute, type Req, sendFile, sendJson } from "../http.ts";
import type { AppContext } from "../projects.ts";

export const SANDBOXED_CSP: string =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https: blob:;" +
  " style-src 'unsafe-inline' https:; img-src https: data: blob:; font-src https: data:; media-src data: blob:;" +
  " worker-src blob:";

const HASH_NAMED_CACHE_CONTROL: string = "private, max-age=31536000, immutable";
const SCRIPTABLE_FIGURE: RegExp = /\.(svg|html)$/;
const NO_SUCH_FIGURE: string = "no such figure";

export function canvasRoutes({ projects }: Pick<AppContext, "projects">): HttpRoute[] {
  async function figures(request: Req, response: ServerResponse): Promise<void> {
    const body: CanvasBody = { figures: projects.forRequest(request).canvas.list() };
    sendJson(response, body);
  }

  async function figure(request: Req, response: ServerResponse): Promise<void> {
    const file = projects.forRequest(request).canvas.path(request.params.name);
    if (file === null) return sendJson(response, { error: NO_SUCH_FIGURE }, 404);
    sendFile(response, file, {
      "cache-control": HASH_NAMED_CACHE_CONTROL,
      "x-content-type-options": "nosniff",
      ...(SCRIPTABLE_FIGURE.test(file) ? { "content-security-policy": SANDBOXED_CSP } : {}),
    });
  }

  async function remove(request: Req, response: ServerResponse): Promise<void> {
    if (!projects.forRequest(request).canvas.remove(Number(request.params.id)))
      return sendJson(response, { error: NO_SUCH_FIGURE }, 404);
    sendJson(response, { ok: true });
  }

  async function change(request: Req, response: ServerResponse): Promise<void> {
    const { canvas } = projects.forRequest(request);
    const made = canvas.change(Number(request.params.id), await request.json());
    if (made === null) return sendJson(response, { error: NO_SUCH_FIGURE }, 404);
    if (typeof made === "string") throw new BadRequest(made);
    sendJson(response, made);
  }

  return [
    [["GET"], /^\/api\/canvas$/, figures],
    [["GET"], /^\/api\/canvas\/(?<name>[0-9a-f]+\.[a-z]+)$/, figure],
    [["DELETE"], /^\/api\/canvas\/(?<id>[0-9]+)$/, remove],
    [["POST"], /^\/api\/canvas\/(?<id>[0-9]+)$/, change],
  ];
}
