import type { ServerResponse } from "node:http";
import type { ChangeBody } from "../../core/wire.ts";
import { type HttpRoute, type Req, sendJson } from "../http.ts";
import type { AppContext } from "../projects.ts";

export function changeRoutes({ projects }: Pick<AppContext, "projects">): HttpRoute[] {
  async function change(request: Req, response: ServerResponse): Promise<void> {
    const body: ChangeBody = {
      change: projects.forRequest(request).changes.view(request.query.get("chat") ?? ""),
    };
    sendJson(response, body);
  }

  async function diff(request: Req, response: ServerResponse): Promise<void> {
    const file = request.query.get("file") ?? "";
    const body = projects.forRequest(request).changes.diff(request.query.get("chat") ?? "", file);
    if (body === null) return sendJson(response, { error: `not part of the change: ${file}` }, 404);
    sendJson(response, body);
  }

  async function putBack(request: Req, response: ServerResponse): Promise<void> {
    const { chat, file } = await request.json();
    if (typeof chat !== "string" || typeof file !== "string")
      return sendJson(response, { error: "chat and file must be strings" }, 400);
    const { changes, channels, orch, steering } = projects.forRequest(request);
    const outcome = changes.putBack(chat, file);
    if (outcome === "none")
      return sendJson(response, { error: `not part of the change: ${file}` }, 404);
    if (outcome === "edited")
      return sendJson(response, { error: `${file} changed after the agent's turn: it stays` }, 409);
    orch.conductor.wake();
    steering.noteOrOwe(chat, `[luxebots] The human put ${file} back as it was before your change.`);
    await channels.notify(chat, `${file} is back as it was`);
    sendJson(response, { ok: true });
  }

  return [
    [["GET"], /^\/api\/changes$/, change],
    [["POST"], /^\/api\/changes\/back$/, putBack],
    [["GET"], /^\/api\/changes\/diff$/, diff],
  ];
}
