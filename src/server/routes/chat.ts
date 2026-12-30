/** The chat box and what surrounds it: status, the project switch, the one input, what was said, the live stream. */
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { ForkRefused } from "../../chat/context.ts";
import { type Attachment, AUTO, asEffort, asImageType, PDF } from "../../core/domain.ts";
import { chatSource } from "../../core/uilog.ts";
import type {
  Chat,
  JobsBody,
  PdfSpot,
  QueuedMessage,
  StatusBody,
  StopBody,
} from "../../core/wire.ts";
import { FLOWS_OFF } from "../../orchestrator/orchestrator.ts";
import { loadOrNone } from "../../repo/checks.ts";
import { searchFiles } from "../../repo/repo.ts";
import { type Json, resolveReal } from "../../std/compat.ts";
import {
  adminOnly,
  BadRequest,
  field,
  type HttpRoute,
  type Req,
  type RouteHandler,
  sendJson,
  sse,
} from "../http.ts";
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES, MAX_PDF_BYTES } from "../images.ts";
import { deleteChat, fork, type Project, steer } from "../project.ts";
import { folderRefusal, type Server } from "../projects.ts";

/** The model a message asks for (`AUTO`: the router's pick), or null: the default. */
const modelIn = (pick: unknown): string | null =>
  typeof pick === "string" && pick !== "" ? pick : null;

/** `images` of a message: the list, an error text (400), or null when one is too large (413). */
function parseAttachments(raw: unknown): Attachment[] | string | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_ATTACHMENTS)
    return `images: at most ${MAX_ATTACHMENTS}`;
  const out: Attachment[] = [];
  for (const x of raw as ({ mediaType?: unknown; data?: unknown; name?: unknown } | null)[]) {
    const type = x?.mediaType === PDF ? PDF : asImageType(x?.mediaType);
    if (type === null || typeof x?.data !== "string")
      return "images: a png, jpeg, gif, webp or pdf";
    const name = typeof x.name === "string" ? x.name.slice(-200) : "";
    out.push({
      mediaType: type,
      data: x.data,
      ...(type === PDF ? { name: name || "document.pdf" } : {}),
    });
  }
  const most = (i: Attachment) => (i.mediaType === PDF ? MAX_PDF_BYTES : MAX_IMAGE_BYTES);
  return out.some((i) => Buffer.byteLength(i.data, "base64") > most(i)) ? null : out;
}

/** `about` of a message: where in a PDF it was asked; undefined: nowhere, or not well said. */
function parsePdfSpot(raw: unknown): PdfSpot | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { thread, file, page, box, label, quote, marks, around } = raw as Record<string, unknown>;
  const share = (n: unknown): n is number => typeof n === "number" && n >= 0 && n <= 1;
  if (typeof thread !== "string" || typeof file !== "string") return undefined;
  if (typeof label !== "string" || typeof quote !== "string") return undefined;
  if (thread === "" || thread.length > 64 || file.length > 1000 || quote.length > 12_000)
    return undefined;
  if (typeof page !== "number" || !Number.isInteger(page) || page < 1) return undefined;
  if (!Array.isArray(box) || box.length !== 4 || !box.every(share)) return undefined;
  if (around !== undefined && (typeof around !== "string" || around.length > 12_000))
    return undefined;
  const line = (m: unknown): boolean =>
    Array.isArray(m) &&
    m.length === 5 &&
    Number.isInteger(m[0]) &&
    m[0] > 0 &&
    m.slice(1).every(share);
  if (marks !== undefined && !(Array.isArray(marks) && marks.length <= 1000 && marks.every(line)))
    return undefined;
  return {
    thread,
    file,
    page,
    box: box as PdfSpot["box"],
    label: label.slice(0, 200),
    quote,
    ...(marks !== undefined && { marks: marks as PdfSpot["marks"] }),
    ...(around !== undefined && { around }),
  };
}

export function chatRoutes(
  s: Pick<Server, "projects" | "auth" | "apps" | "nothing" | "meter" | "luxebots" | "app">,
): HttpRoute[] {
  const { projects, auth, apps, nothing, meter, luxebots } = s;
  const cur = (req: Req): Project => projects.of(req);

  /** The chat of a request body; never a feature's channel. */
  const chatOf = (body: Json): string => {
    const chat = field(body, "chat");
    return chatSource(chat, apps.keys()) ? chat : "";
  };

  async function status(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    const copies = p.copies?.can() ?? false; // asked beside the rest: the page waits for this answer
    const claude = await auth.cli.view();
    const body: StatusBody = {
      loggedIn: await auth.loggedIn(),
      rateLimit: meter.quota(),
      repo: projects.label(p),
      repos: projects.known(p.user),
      user: req.user.name, // "" = a personal install: nobody to sign out
      app: s.app,
      admin: req.user.admin,
      routines: cur(req).routines !== null,
      // a company server's repo is an empty folder on its disk, not the app the user runs
      preview: projects.remote ? null : (loadOrNone(p.repo)?.staging?.url ?? null),
      setup: claude.problem,
      updates: req.user.admin && (claude.newer !== null || luxebots().newer !== null),
      email: req.user.admin ? auth.email() : "",
      flows: p.orch.flowsOn,
      approval: p.settings.approval(),
      copies: await copies,
    };
    sendJson(res, body);
  }

  /** The projects the web UI lists beside the chats. */
  async function projectList(req: Req, res: ServerResponse): Promise<void> {
    sendJson(res, projects.list(req.user.name));
  }

  /**
   * The web UI's picker: on a company server one of the user's own workspaces; on a personal
   * install any folder, typed as a full path (the quotes of Explorer's "Copy as path" are
   * dropped). A relative path is refused: the server's folder is not where the user stands.
   */
  async function switchProject(req: Req, res: ServerResponse): Promise<void> {
    const user = req.user.name;
    let ws = field(await req.json(), "repo")
      .trim()
      .replace(/^"(.*)"$/, "$1");
    if (projects.remote) {
      if (!projects.known(user).includes(ws)) {
        return sendJson(res, { error: `unknown workspace: ${ws}` }, 400);
      }
    } else {
      const why = folderRefusal(ws);
      if (why !== null) return sendJson(res, { error: why }, 400);
      ws = resolveReal(ws);
    }
    const p = projects.for(user, ws);
    projects.use(p);
    sendJson(res, { ok: true, repo: projects.label(p) });
  }

  /** `POST /api/projects/remove` `{repo}`: off the list; its folder and its tasks stay. */
  async function removeProject(req: Req, res: ServerResponse): Promise<void> {
    const why = projects.remove(field(await req.json(), "repo"));
    sendJson(res, why === null ? { ok: true } : { error: why }, why === null ? 200 : 409);
  }

  /** The one input: `/commands` go to the harness, everything else to the lobby. */
  async function say(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    const body = await req.json();
    if (typeof body.text !== "string")
      return sendJson(res, { error: "text must be a string" }, 400);
    const text = body.text.trim();
    const chat = chatOf(body);
    const id = field(body, "id"); // the client's own: `delivered` names it
    const kind = body.kind ?? "steer";
    if (kind !== "steer" && kind !== "follow_up") {
      return sendJson(res, { error: 'kind must be "steer" or "follow_up"' }, 400);
    }
    const images = parseAttachments(body.images);
    if (typeof images === "string") return sendJson(res, { error: images }, 400);
    if (images === null)
      return sendJson(res, { error: "an image is over 5 MB, or a PDF over 20 MB" }, 413);
    const { mode } = body;
    if (mode !== undefined && mode !== "one" && mode !== "analysis" && mode !== "team") {
      return sendJson(res, { error: 'mode must be "one", "analysis" or "team"' }, 400);
    }
    const { place } = body;
    if (place !== undefined && place !== "copy" && place !== "folder") {
      return sendJson(res, { error: 'place must be "copy" or "folder"' }, 400);
    }
    const about = parsePdfSpot(body.about);
    if (body.about !== undefined && about === undefined) {
      return sendJson(res, { error: "about must be a part of a PDF" }, 400);
    }
    if (text === "" && images.length === 0) {
      return sendJson(res, { error: "a message needs text, an image or a PDF" }, 400);
    }
    if (text.startsWith("/")) {
      if (images.length > 0)
        return sendJson(res, { error: "a command takes no image and no PDF" }, 400);
      const host = req.header("host");
      await p.commands.run(text, {
        chat,
        kit: nothing,
        admin: req.user.admin,
        via: "web",
        origin: host === "" ? undefined : `${req.scheme}://${host}`,
      });
      return sendJson(res, { ok: true });
    }
    if (!(await auth.loggedIn())) {
      const problem = await auth.cli.problem();
      return sendJson(res, { error: problem?.text ?? "not logged in: type /login" }, 409);
    }
    if (mode === "team" && !p.orch.flowsOn) return sendJson(res, { error: FLOWS_OFF }, 409);
    if (place === "copy") {
      if (p.copies === null || !(await p.copies.can())) {
        const why =
          "this folder is no git repository with a commit in it: a task has no copy of it";
        return sendJson(res, { error: why }, 409);
      }
      p.copies.choose(chat, text);
    }
    const base = {
      chat,
      model: modelIn(body.model),
      effort: body.effort === AUTO ? AUTO : asEffort(body.effort),
      kit: nothing,
      images,
    };
    if (kind === "follow_up") {
      // after the running turn: the queue keeps it (and sends it at once when none runs)
      p.queue.add(chat, {
        id: id === "" ? randomUUID() : id,
        text,
        images,
        model: base.model,
        effort: base.effort,
        ...(about ? { about } : {}),
      });
    } else {
      // the running turn reads it, else it is a turn of its own, and a paused queue runs again
      steer(p, chat, text, { ...base, mode, about, ...(id === "" ? {} : { id }) });
    }
    sendJson(res, { ok: true });
  }

  /** What humans saw in one channel: a lobby chat or a feature. */
  async function channelLog(req: Req, res: ServerResponse): Promise<void> {
    sendJson(res, cur(req).log.load(req.query.get("channel") ?? ""));
  }

  async function chatList(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    const rows: Chat[] = p.log.chats(apps.keys()).map((c) => ({
      ...c,
      running: p.lobby.running(c.id),
      copy: p.copies?.view(c.id) ?? undefined,
      analysis: p.analyses.has(c.id) || undefined,
    }));
    sendJson(res, rows);
  }

  async function search(req: Req, res: ServerResponse): Promise<void> {
    const q = (req.query.get("q") ?? "").trim();
    sendJson(res, [...q].length >= 2 ? cur(req).log.search(q) : []);
  }

  /** The jobs the harness runs: those running and those that ended in the last minute. */
  async function jobs(req: Req, res: ServerResponse): Promise<void> {
    const body: JobsBody = { jobs: cur(req).channels.jobs() };
    sendJson(res, body);
  }

  async function stream(req: Req, res: ServerResponse): Promise<void> {
    const channels = cur(req).channels;
    const q = channels.subscribe();
    await sse(res, async function* (signal) {
      try {
        for (;;) yield JSON.stringify(await q.get(signal));
      } finally {
        channels.unsubscribe(q);
      }
    });
  }

  /**
   * Stop: abort every turn of the chat, the running one and those waiting in line. `back`: the
   * steers the developer was not reported to have read, for the human to have again; `follow_ups`:
   * the follow-ups still queued (drained first: the `stopped` end must find the queue empty).
   */
  async function stop(req: Req, res: ServerResponse): Promise<void> {
    const { lobby, queue, steering } = cur(req);
    const chat = chatOf(await req.json());
    const back = steering.unread(chat); // before the abort, which would lose them
    const followUps: QueuedMessage[] = queue
      .drain(chat)
      .map(({ id, text, images }) => ({ id, text, images }));
    const body: StopBody = { stopped: lobby.stop(chat), back, followUps };
    sendJson(res, body);
  }

  /** Every chat's follow-up queue. */
  async function queues(req: Req, res: ServerResponse): Promise<void> {
    sendJson(res, cur(req).queue.all());
  }

  /** Send next: the chat's queue runs again, its first card goes now when no turn runs. */
  async function queueNext(req: Req, res: ServerResponse): Promise<void> {
    cur(req).queue.next(chatOf(await req.json()));
    sendJson(res, { ok: true });
  }

  /**
   * `POST /api/agents/stop|steer|revive` `{channel, id, text}`: one running agent, beside the chat's own
   * Stop. `channel` is a chat (`id`: a subagent of its developer) or a feature (`id`: one of its tasks,
   * stop only: its run is one message). The owner's: a company server's member is refused.
   */
  const agent = (verb: "stop" | "steer" | "revive"): RouteHandler =>
    adminOnly(async (req, res) => {
      const body = await req.json();
      const [channel, id, text] = [
        field(body, "channel"),
        field(body, "id"),
        field(body, "text").trim(),
      ];
      if (id === "") throw new BadRequest("id must be a non-empty string");
      if (verb !== "stop" && text === "") throw new BadRequest("text must be a non-empty string");
      const { subagents } = cur(req);
      const chat = chatSource(channel, apps.keys()) !== null;
      if (!chat && verb !== "stop") {
        return sendJson(
          res,
          { error: "a feature's task takes no words: stop it, or reject at its gate" },
          409,
        );
      }
      const done = !chat
        ? subagents.stopTask(channel, id)
        : verb === "stop"
          ? await subagents.stop(channel, id)
          : verb === "steer"
            ? subagents.steer(channel, id, text, nothing)
            : subagents.revive(channel, id, text, nothing);
      sendJson(
        res,
        done.ok ? { ok: true, note: done.note } : { error: done.note },
        done.ok ? 200 : 409,
      );
    });

  /** A card, whole, out of the queue (Edit, Delete, Alt+Up, Steer now): null when it was sent or taken already. */
  async function queueTake(req: Req, res: ServerResponse): Promise<void> {
    const body = await req.json();
    const item = cur(req).queue.take(chatOf(body), field(body, "id"));
    sendJson(res, { item: item && { id: item.id, text: item.text, images: item.images } });
  }

  /** Take a steer back before it reached the developer: `removed` is false when it already has. */
  async function withdraw(req: Req, res: ServerResponse): Promise<void> {
    const body = await req.json();
    sendJson(res, { removed: cur(req).steering.withdraw(chatOf(body), field(body, "id")) });
  }

  /** A new chat forked from the message at log row `message` of `channel`: its channel and the message's words. */
  async function forkChat(req: Req, res: ServerResponse): Promise<void> {
    const body = await req.json();
    const row = body.message;
    if (typeof row !== "number" || !Number.isInteger(row)) {
      return sendJson(res, { error: "message must be a log row id" }, 400);
    }
    try {
      sendJson(res, await fork(cur(req), field(body, "channel"), row));
    } catch (e) {
      if (!(e instanceof ForkRefused)) throw e;
      sendJson(res, { error: e.message }, 409);
    }
  }

  /** `POST /api/chats/delete` `{chat}`: for good. */
  async function removeChat(req: Req, res: ServerResponse): Promise<void> {
    const { chat } = await req.json();
    if (typeof chat !== "string" || chatSource(chat, apps.keys()) === null) {
      throw new BadRequest(`no task: ${chat}`); // "" is one: the web's first chat
    }
    const why = await deleteChat(cur(req), chat);
    sendJson(res, why === null ? { ok: true } : { error: why }, why === null ? 200 : 409);
  }

  /** The composer's `@` list: files of the project's repo. */
  async function files(req: Req, res: ServerResponse): Promise<void> {
    sendJson(res, await searchFiles(cur(req).repo, (req.query.get("q") ?? "").trim()));
  }

  return [
    [["GET"], /^\/api\/log$/, channelLog],
    [["GET"], /^\/api\/status$/, status],
    [["POST"], /^\/api\/project$/, switchProject],
    [["GET"], /^\/api\/projects$/, projectList],
    [["POST"], /^\/api\/projects\/remove$/, removeProject],
    [["POST"], /^\/api\/lobby$/, say],
    [["POST"], /^\/api\/lobby\/stop$/, stop],
    [["POST"], /^\/api\/lobby\/withdraw$/, withdraw],
    [["GET"], /^\/api\/queues$/, queues],
    [["POST"], /^\/api\/queue\/next$/, queueNext],
    [["POST"], /^\/api\/queue\/take$/, queueTake],
    [["GET"], /^\/api\/chats$/, chatList],
    [["POST"], /^\/api\/chats\/fork$/, forkChat],
    [["POST"], /^\/api\/chats\/delete$/, removeChat],
    [["GET"], /^\/api\/files$/, files],
    [["GET"], /^\/api\/jobs$/, jobs],
    [["POST"], /^\/api\/agents\/stop$/, agent("stop")],
    [["POST"], /^\/api\/agents\/steer$/, agent("steer")],
    [["POST"], /^\/api\/agents\/revive$/, agent("revive")],
    [["GET"], /^\/api\/search$/, search],
    [["GET"], /^\/api\/stream$/, stream],
  ];
}
