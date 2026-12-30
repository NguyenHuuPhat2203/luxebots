/** What the page asks of the machine the server is on: which models its Claude Code offers, and what the agents use of it. */
import type { ModelsBody, UsageBody } from "../../core/wire.ts";
import { type HttpRoute, sendJson } from "../http.ts";
import type { Server } from "../projects.ts";

export function machineRoutes(s: Pick<Server, "models" | "usage">): HttpRoute[] {
  const { usage } = s;
  return [
    [
      ["GET"],
      /^\/api\/models$/,
      async (req, res) => {
        const body: ModelsBody = await s.models.view(req.query.has("again"));
        sendJson(res, body);
      },
    ],
    // a company server's processes are nobody's business
    ...(usage === null
      ? []
      : ([
          [
            ["GET"],
            /^\/api\/usage$/,
            async (_req, res) => {
              const body: UsageBody | null = await usage.view();
              sendJson(res, body);
            },
          ],
        ] satisfies HttpRoute[])),
  ];
}
