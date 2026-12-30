/** What the Changes pane reads: the change a chat's developer has open, and one of its files as a diff. */
import type { ServerResponse } from "node:http";
import type { ChangeBody } from "../../core/wire.ts";
import { type HttpRoute, type Req, sendJson } from "../http.ts";
import type { Server } from "../projects.ts";

export function changeRoutes(s: Pick<Server, "projects">): HttpRoute[] {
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

  /** One file of that change goes back as it was before it; 409: the human changed it since. */
  async function putBack(req: Req, res: ServerResponse): Promise<void> {
    const { chat, file } = await req.json();
    if (typeof chat !== "string" || typeof file !== "string")
      return sendJson(res, { error: "chat and file must be strings" }, 400);
    const { changes, channels, orch, steering } = s.projects.of(req);
    const done = changes.putBack(chat, file);
    if (done === "none") return sendJson(res, { error: `not part of the change: ${file}` }, 404);
    if (done === "edited")
      return sendJson(res, { error: `${file} changed after the agent's turn: it stays` }, 409);
    orch.conductor.wake(); // the file is free now
    steering.word(chat, `[luxebots] The human put ${file} back as it was before your change.`);
    await channels.notify(chat, `${file} is back as it was`);
    sendJson(res, { ok: true });
  }

  return [
    [["GET"], /^\/api\/changes$/, change],
    [["POST"], /^\/api\/changes\/back$/, putBack],
    [["GET"], /^\/api\/changes\/diff$/, diff],
  ];
}
