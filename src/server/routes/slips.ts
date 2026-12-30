/** The slips waiting for a human, and the one route that answers any of them (`../slips.ts`). */
import type { ServerResponse } from "node:http";
import type { CopyTo, SlipsBody } from "../../core/wire.ts";
import type { Json } from "../../std/compat.ts";
import { adminOnly, BadRequest, field, type HttpRoute, type Req, sendJson } from "../http.ts";
import type { Project } from "../project.ts";
import type { Server } from "../projects.ts";
import { answer, dropCopy, listSlips, takeCopy } from "../slips.ts";

const isTo = (x: unknown): x is CopyTo => x === "folder" || x === "pr" || x === "mix";

export function slipRoutes(s: Pick<Server, "projects">): HttpRoute[] {
  const cur = (req: Req): Project => s.projects.of(req);

  async function waiting(req: Req, res: ServerResponse): Promise<void> {
    const body: SlipsBody = { slips: listSlips(cur(req)) };
    sendJson(res, body);
  }

  /** The web card's answer to any slip: `{channel, key, approved, reason?, output?, scope?, to?}`. */
  async function answered(req: Req, res: ServerResponse): Promise<void> {
    const body = await req.json();
    const { channel, key, approved, output } = body;
    if (typeof channel !== "string" || typeof key !== "string" || key === "") {
      throw new BadRequest("channel and key must be strings, and key must not be empty");
    }
    if (typeof approved !== "boolean") throw new BadRequest("approved must be true or false");
    if (
      output !== undefined &&
      output !== null &&
      (typeof output !== "object" || Array.isArray(output))
    ) {
      throw new BadRequest("output must be an object");
    }
    if (body.to !== undefined && !isTo(body.to)) {
      throw new BadRequest('to must be "folder", "pr" or "mix"');
    }
    const done = await answer(cur(req), channel, key, {
      approved,
      reason: field(body, "reason"),
      ...(output ? { output: output as Json } : {}),
      scope: body.scope === "chat" ? "chat" : "once",
      to: body.to,
    });
    if ("error" in done) return sendJson(res, { error: done.error }, done.status);
    sendJson(res, { note: done.note });
  }

  /** `POST /api/copy` `{chat, to}`: what the chat's copy holds goes where `to` says, a slip up or not; `to: "discard"` throws the copy away. */
  async function copy(req: Req, res: ServerResponse): Promise<void> {
    const body = await req.json();
    const chat = field(body, "chat");
    const { to } = body;
    if (to !== "discard" && !isTo(to)) {
      throw new BadRequest('to must be "folder", "pr", "mix" or "discard"');
    }
    const p = cur(req);
    const done = to === "discard" ? await dropCopy(p, chat) : await takeCopy(p, chat, to);
    if ("error" in done) return sendJson(res, { error: done.error }, done.status);
    sendJson(res, { note: done.note });
  }

  return [
    [["GET"], /^\/api\/slips$/, waiting],
    [["POST"], /^\/api\/slips\/answer$/, answered],
    [["POST"], /^\/api\/copy$/, adminOnly(copy)],
  ];
}
