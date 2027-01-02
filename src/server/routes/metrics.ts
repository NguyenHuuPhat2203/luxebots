import type { ServerResponse } from "node:http";
import type { MetricsBody } from "../../core/wire.ts";
import { type HttpRoute, type Req, sendJson } from "../http.ts";
import type { AppContext } from "../projects.ts";

export function metricRoutes({ projects }: Pick<AppContext, "projects">): HttpRoute[] {
  async function list(request: Req, response: ServerResponse): Promise<void> {
    const body: MetricsBody = { metrics: projects.forRequest(request).metrics.list() };
    sendJson(response, body);
  }

  async function drop(request: Req, response: ServerResponse): Promise<void> {
    if (!projects.forRequest(request).metrics.drop(request.params.slug))
      return sendJson(response, { error: "no such metric" }, 404);
    sendJson(response, { ok: true });
  }

  return [
    [["GET"], /^\/api\/metrics$/, list],
    [["DELETE"], /^\/api\/metrics\/(?<slug>[a-z0-9_]+)$/, drop],
  ];
}
