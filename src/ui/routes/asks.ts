/** The slips waiting for a human, and the one route that answers any of them (`../asks.ts`). */
import type { ServerResponse } from "node:http";
import type { Json } from "../../compat.ts";
import type { AsksBody } from "../../wire.ts";
import { answer, listAsks } from "../asks.ts";
import { BadRequest, field, type Req, type Route, sendJson } from "../http.ts";
import type { Project } from "../project.ts";
import type { Server } from "../projects.ts";

export function askRoutes(s: Pick<Server, "projects">): Route[] {
  const cur = (req: Req): Project => s.projects.current(req.user.name);

  async function asks(req: Req, res: ServerResponse): Promise<void> {
    const body: AsksBody = { asks: listAsks(cur(req)) };
    sendJson(res, body);
  }

  /** The web card's answer to any slip: `{channel, key, approved, reason?, output?, scope?}`. */
  async function reply(req: Req, res: ServerResponse): Promise<void> {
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
    const done = await answer(cur(req), channel, key, {
      approved,
      reason: field(body, "reason"),
      output: (output ?? null) as Json | null,
      scope: body.scope === "chat" ? "chat" : "once",
    });
    if ("error" in done) return sendJson(res, { error: done.error }, done.status);
    sendJson(res, { note: done.note });
  }

  return [
    [["GET"], /^\/api\/asks$/, asks],
    [["POST"], /^\/api\/asks\/answer$/, reply],
  ];
}
