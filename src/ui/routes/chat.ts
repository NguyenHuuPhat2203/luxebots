/** The chat box and what surrounds it: status, the project switch, the one input, what was said, the live stream. */
import type { ServerResponse } from "node:http";
import { isDir, resolveReal } from "../../compat.ts";
import { chatSource } from "../../uilog.ts";
import type { StatusBody } from "../../wire.ts";
import { effortPick } from "../editor_chat.ts";
import { field, type Req, type Route, sendJson, sse } from "../http.ts";
import type { Project } from "../project.ts";
import type { Server } from "../projects.ts";

/** Composer value -> explicit pick, or null when the router should decide. */
function auto(pick: unknown): string | null {
  return pick === undefined || pick === null || pick === "" || pick === "auto"
    ? null
    : (pick as string);
}

export function chatRoutes(s: Pick<Server, "projects" | "auth" | "apps" | "nothing">): Route[] {
  const { projects, auth, apps, nothing } = s;
  const cur = (req: Req): Project => projects.current(req.user.name);

  async function status(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    const body: StatusBody = {
      logged_in: await auth.loggedIn(),
      rate_limit: p.orch.rateLimit(),
      repo: projects.label(p),
      repos: projects.known(p.user),
      user: req.user.name, // "" = a personal install: nobody to sign out
      admin: req.user.admin,
      routines: cur(req).routines !== null,
    };
    sendJson(res, body);
  }

  async function switchProject(req: Req, res: ServerResponse): Promise<void> {
    const user = req.user.name;
    let ws = field(await req.json(), "repo");
    if (projects.remote) {
      if (!projects.known(user).includes(ws)) {
        return sendJson(res, { error: `unknown workspace: ${ws}` }, 400);
      }
    } else if (!isDir(ws)) {
      return sendJson(res, { error: `not a directory: ${ws}` }, 400);
    } else {
      ws = resolveReal(ws);
    }
    projects.use(projects.for(user, ws));
    sendJson(res, { ok: true, repo: projects.label(cur(req)) });
  }

  /** The one input: `/commands` go to the harness, everything else to the lobby. */
  async function say(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    const body = await req.json();
    if (typeof body.text !== "string")
      return sendJson(res, { error: "text must be a string" }, 400);
    const text = body.text.trim();
    let chat = field(body, "chat");
    chat = chatSource(chat, apps.keys()) ? chat : ""; // never a feature's channel
    if (text.startsWith("/")) {
      await p.commands.run(text, { chat, kit: nothing, admin: req.user.admin, via: "web" });
      return sendJson(res, { ok: true });
    }
    if (!(await auth.loggedIn())) {
      return sendJson(res, { error: "not logged in: type /login" }, 409);
    }
    // The chat's developer is at work: it reads this as soon as its current step is done.
    const told = p.lobby.tell(chat, text);
    p.channel.push({
      type: "human",
      feature_id: chat,
      text,
      at: Math.trunc(Date.now() / 1000),
      ...(told ? { told: true } : {}),
    });
    if (!told) {
      p.lobby.say(text, {
        chat,
        model: auto(body.model),
        effort: effortPick(body.effort),
        kit: nothing,
      });
    }
    sendJson(res, { ok: true });
  }

  /** What humans saw in one channel: a lobby chat or a feature. */
  async function channelLog(req: Req, res: ServerResponse): Promise<void> {
    sendJson(res, cur(req).log.load(req.query.get("channel") ?? ""));
  }

  async function chatList(req: Req, res: ServerResponse): Promise<void> {
    sendJson(res, cur(req).log.chats(apps.keys()));
  }

  async function search(req: Req, res: ServerResponse): Promise<void> {
    const q = (req.query.get("q") ?? "").trim();
    sendJson(res, [...q].length >= 2 ? cur(req).log.search(q) : []);
  }

  async function stream(req: Req, res: ServerResponse): Promise<void> {
    const channel = cur(req).channel;
    const q = channel.subscribe();
    await sse(res, async function* (signal) {
      try {
        for (;;) yield JSON.stringify(await q.get(signal));
      } finally {
        channel.unsubscribe(q);
      }
    });
  }

  return [
    [["GET"], /^\/api\/log$/, channelLog],
    [["GET"], /^\/api\/status$/, status],
    [["POST"], /^\/api\/project$/, switchProject],
    [["POST"], /^\/api\/lobby$/, say],
    [["GET"], /^\/api\/chats$/, chatList],
    [["GET"], /^\/api\/search$/, search],
    [["GET"], /^\/api\/stream$/, stream],
  ];
}
