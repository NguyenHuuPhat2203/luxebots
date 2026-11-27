/** What the Changes pane reads: the change a chat's developer has open, and one of its files as a diff. */
import type { ServerResponse } from "node:http";
import type { ChangeBody } from "../../core/wire.ts";
import { type Req, type Route, sendJson } from "../http.ts";
import type { Server } from "../projects.ts";

export function changeRoutes(s: Pick<Server, "projects">): Route[] {
  /** The open change of `?chat=` (the default web chat when it is missing), also while its turn still runs. */
  async function change(req: Req, res: ServerResponse): Promise<void> {
    const body: ChangeBody = {
      change: s.projects.of(req).changes.view(req.query.get("chat") ?? ""),
    };
    sendJson(res, body);
  }

  /** `?file=` of that change as a diff; 404 when the chat has no change or the file is not one of its files. */
  async function diff(req: Req, res: ServerResponse): Promise<void> {
    const file = req.query.get("file") ?? "";
    const body = s.projects.of(req).changes.diff(req.query.get("chat") ?? "", file);
    if (body === null) return sendJson(res, { error: `not part of the change: ${file}` }, 404);
    sendJson(res, body);
  }

  return [
    [["GET"], /^\/api\/changes$/, change],
    [["GET"], /^\/api\/changes\/diff$/, diff],
  ];
}
