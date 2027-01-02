import type { ServerResponse } from "node:http";
import type { ModelsBody, UsageBody } from "../../core/wire.ts";
import { type HttpRoute, type Req, sendJson } from "../http.ts";
import type { AppContext } from "../projects.ts";

export function machineRoutes({
  models,
  usage,
}: Pick<AppContext, "models" | "usage">): HttpRoute[] {
  const routes: HttpRoute[] = [
    [
      ["GET"],
      /^\/api\/models$/,
      async (request: Req, response: ServerResponse): Promise<void> => {
        const body: ModelsBody = request.query.has("again")
          ? await models.refresh()
          : await models.view();
        sendJson(response, body);
      },
    ],
  ];
  if (usage !== null) {
    routes.push([
      ["GET"],
      /^\/api\/usage$/,
      async (_request: Req, response: ServerResponse): Promise<void> => {
        const body: UsageBody | null = await usage.view();
        sendJson(response, body);
      },
    ]);
  }
  return routes;
}
