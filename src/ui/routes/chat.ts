/** The chat box and what surrounds it: status, the project switch, the one input, what was said, the live stream. */
import type { ServerResponse } from "node:http";
import { isDir, resolveReal } from "../../compat.ts";
import { asEffort, asImageType, type Image } from "../../domain.ts";
import { searchFiles } from "../../repo.ts";
import { chatSource } from "../../uilog.ts";
import type { Chat, JobsBody, StatusBody } from "../../wire.ts";
import { field, type Req, type Route, sendJson, sse } from "../http.ts";
import type { Project } from "../project.ts";
import type { Server } from "../projects.ts";

/** Composer value -> explicit pick, or null when the router should decide (auto, empty, or no model name). */
function auto(pick: unknown): string | null {
  return typeof pick === "string" && pick !== "auto" && pick !== "" ? pick : null;
}

const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** `images` of a message: the list, an error text (400), or null when one is over 5 MB (413). */
function attached(raw: unknown): Image[] | string | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_IMAGES) return `images: at most ${MAX_IMAGES}`;
  const out: Image[] = [];
  for (const x of raw) {
    const media_type = asImageType((x as { media_type?: unknown } | null)?.media_type);
    const data = (x as { data?: unknown } | null)?.data;
    if (media_type === null || typeof data !== "string") return "images: a png, jpeg, gif or webp";
    out.push({ media_type, data });
  }
  return out.some((i) => Buffer.byteLength(i.data, "base64") > MAX_IMAGE_BYTES) ? null : out;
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
    const images = attached(body.images);
    if (typeof images === "string") return sendJson(res, { error: images }, 400);
    if (images === null) return sendJson(res, { error: "an image is over 5 MB" }, 413);
    if (text.startsWith("/")) {
      if (images.length > 0) return sendJson(res, { error: "a command takes no image" }, 400);
      await p.commands.run(text, { chat, kit: nothing, admin: req.user.admin, via: "web" });
      return sendJson(res, { ok: true });
    }
    if (!(await auth.loggedIn())) {
      return sendJson(res, { error: "not logged in: type /login" }, 409);
    }
    // The chat's developer is at work: it reads this as soon as its current step is done.
    // A message with images is never told (`tell` takes text only): it is the next turn.
    const told = images.length === 0 && p.lobby.tell(chat, text);
    p.channel.human(chat, text, told, undefined, images.length);
    if (!told) {
      p.lobby.say(text, {
        chat,
        model: auto(body.model),
        effort: asEffort(body.effort),
        kit: nothing,
        images,
      });
    }
    sendJson(res, { ok: true });
  }

  /** What humans saw in one channel: a lobby chat or a feature. */
  async function channelLog(req: Req, res: ServerResponse): Promise<void> {
    sendJson(res, cur(req).log.load(req.query.get("channel") ?? ""));
  }

  async function chatList(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    const rows: Chat[] = p.log
      .chats(apps.keys())
      .map((c) => ({ ...c, running: p.lobby.running(c.id) }));
    sendJson(res, rows);
  }

  async function search(req: Req, res: ServerResponse): Promise<void> {
    const q = (req.query.get("q") ?? "").trim();
    sendJson(res, [...q].length >= 2 ? cur(req).log.search(q) : []);
  }

  /** The jobs the harness runs: those running and those that ended in the last minute. */
  async function jobs(req: Req, res: ServerResponse): Promise<void> {
    const body: JobsBody = { jobs: cur(req).channel.jobs() };
    sendJson(res, body);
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

  /** Stop: abort every turn of the chat, the running one and those waiting in line. */
  async function stop(req: Req, res: ServerResponse): Promise<void> {
    const body = await req.json();
    const chat = field(body, "chat");
    sendJson(res, { stopped: cur(req).lobby.stop(chatSource(chat, apps.keys()) ? chat : "") });
  }

  /** The composer's `@` list: files of the project's repo. */
  async function files(req: Req, res: ServerResponse): Promise<void> {
    sendJson(res, await searchFiles(cur(req).repo, (req.query.get("q") ?? "").trim()));
  }

  return [
    [["GET"], /^\/api\/log$/, channelLog],
    [["GET"], /^\/api\/status$/, status],
    [["POST"], /^\/api\/project$/, switchProject],
    [["POST"], /^\/api\/lobby$/, say],
    [["POST"], /^\/api\/lobby\/stop$/, stop],
    [["GET"], /^\/api\/chats$/, chatList],
    [["GET"], /^\/api\/files$/, files],
    [["GET"], /^\/api\/jobs$/, jobs],
    [["GET"], /^\/api\/search$/, search],
    [["GET"], /^\/api\/stream$/, stream],
  ];
}
