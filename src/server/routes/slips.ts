import type { ServerResponse } from "node:http";
import type { CopyTo, SlipsBody } from "../../core/wire.ts";
import type { Json } from "../../std/compat.ts";
import { adminOnly, BadRequest, field, type HttpRoute, type Req, sendJson } from "../http.ts";
import type { AppContext } from "../projects.ts";
import { answer, dropCopy, listSlips, type SlipAnswer, takeCopy } from "../slips.ts";

interface PostedAnswer {
  readonly channel: string;
  readonly key: string;
  readonly reply: SlipAnswer;
}

function isCopyTarget(value: unknown): value is CopyTo {
  return value === "folder" || value === "pr" || value === "mix";
}

function isJsonObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function editedOutput(output: unknown): Json | undefined {
  if (output === undefined || output === null) return undefined;
  if (!isJsonObject(output)) throw new BadRequest("output must be an object");
  return output;
}

function copyTarget(value: unknown): CopyTo | undefined {
  if (value === undefined) return undefined;
  if (!isCopyTarget(value)) throw new BadRequest('to must be "folder", "pr" or "mix"');
  return value;
}

function postedAnswer(body: Json): PostedAnswer {
  const { channel, key, approved } = body;
  if (typeof channel !== "string" || typeof key !== "string" || key === "") {
    throw new BadRequest("channel and key must be strings, and key must not be empty");
  }
  if (typeof approved !== "boolean") throw new BadRequest("approved must be true or false");
  const output = editedOutput(body.output);
  const target = copyTarget(body.to);
  return {
    channel,
    key,
    reply: {
      approved,
      reason: field(body, "reason"),
      ...(output ? { output } : {}),
      scope: body.scope === "chat" ? "chat" : "once",
      to: target,
    },
  };
}

export function slipRoutes({ projects }: Pick<AppContext, "projects">): HttpRoute[] {
  async function waiting(request: Req, response: ServerResponse): Promise<void> {
    const body: SlipsBody = { slips: listSlips(projects.forRequest(request)) };
    sendJson(response, body);
  }

  async function answered(request: Req, response: ServerResponse): Promise<void> {
    const { channel, key, reply } = postedAnswer(await request.json());
    const outcome = await answer(projects.forRequest(request), channel, key, reply);
    if ("error" in outcome) return sendJson(response, { error: outcome.error }, outcome.status);
    sendJson(response, { note: outcome.note });
  }

  async function copy(request: Req, response: ServerResponse): Promise<void> {
    const body = await request.json();
    const chat = field(body, "chat");
    const target = body.to;
    if (target !== "discard" && !isCopyTarget(target)) {
      throw new BadRequest('to must be "folder", "pr", "mix" or "discard"');
    }
    const project = projects.forRequest(request);
    const outcome =
      target === "discard"
        ? await dropCopy(project, chat)
        : await takeCopy(project, chat, { to: target });
    if ("error" in outcome) return sendJson(response, { error: outcome.error }, outcome.status);
    sendJson(response, { note: outcome.note });
  }

  return [
    [["GET"], /^\/api\/slips$/, waiting],
    [["POST"], /^\/api\/slips\/answer$/, answered],
    [["POST"], /^\/api\/copy$/, adminOnly(copy)],
  ];
}
