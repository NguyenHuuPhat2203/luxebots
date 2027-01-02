import type { ServerResponse } from "node:http";
import type { ModelPick } from "../../chat/message_routing.ts";
import { AUTO, asEffort } from "../../core/domain.ts";
import { chatSource } from "../../core/uilog.ts";
import type { Json } from "../../std/values.ts";
import { BadRequest, field, type HttpRoute, type Req, sendJson } from "../http.ts";
import { steer } from "../project.ts";
import type { AppContext } from "../projects.ts";

type ChallengeContext = Pick<AppContext, "projects" | "apps" | "nothing">;

interface Posted extends ModelPick {
  readonly chat: string;
}

function postedIn(apps: ChallengeContext["apps"], body: Json): Posted {
  const chat = field(body, "chat");
  if (!chatSource(chat, apps.keys())) throw new BadRequest("no such chat");
  const effort = field(body, "effort");
  return {
    chat,
    model: field(body, "model") || null,
    effort: effort === AUTO ? AUTO : (asEffort(effort) ?? null),
  };
}

function rowIn(body: Json): number {
  const { row } = body;
  if (typeof row !== "number" || !Number.isInteger(row)) {
    throw new BadRequest("row must be a whole number");
  }
  return row;
}

export function challengeRoutes({ projects, apps, nothing }: ChallengeContext): HttpRoute[] {
  async function start(request: Req, response: ServerResponse): Promise<void> {
    const body = await request.json();
    const { chat, model, effort } = postedIn(apps, body);
    const { lobby } = projects.forRequest(request);
    const refused = lobby.challenge(chat, rowIn(body), { model, effort });
    if (refused !== null) return sendJson(response, { error: refused }, 409);
    sendJson(response, { ok: true });
  }

  async function answer(request: Req, response: ServerResponse): Promise<void> {
    const body = await request.json();
    const { chat, model, effort } = postedIn(apps, body);
    const { choice } = body;
    if (choice !== "send" && choice !== "dismiss") {
      throw new BadRequest('choice must be "send" or "dismiss"');
    }
    const project = projects.forRequest(request);
    const settled = project.lobby.settleChallenge(chat, field(body, "card"), choice);
    if (typeof settled === "string") return sendJson(response, { error: settled }, 409);
    if (settled.instruction !== "") {
      steer(project, chat, settled.instruction, {
        chat,
        model,
        effort,
        kit: nothing,
      });
    }
    sendJson(response, { ok: true });
  }

  return [
    [["POST"], /^\/api\/challenge$/, start],
    [["POST"], /^\/api\/challenge\/answer$/, answer],
  ];
}
