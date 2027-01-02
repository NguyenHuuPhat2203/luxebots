import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { hostname } from "node:os";
import { SINGLE_AGENT_TRAITS } from "../../agents/lobby_agents.ts";
import { ForkRefused } from "../../chat/context.ts";
import { type Attachment, AUTO, asEffort, asImageType, PDF } from "../../core/domain.ts";
import { chatSource } from "../../core/uilog.ts";
import type {
  ChannelMessage,
  ChatListing,
  JobsBody,
  PdfSpot,
  QueuedMessage,
  SingleAgent,
  SquadKind,
  StatusBody,
  StopBody,
} from "../../core/wire.ts";
import { FLOWS_OFF } from "../../orchestrator/orchestrator.ts";
import { loadOrNone } from "../../repo/checks.ts";
import { searchFiles } from "../../repo/repo.ts";
import { resolveReal } from "../../std/files.ts";
import type { Json } from "../../std/values.ts";
import { isRecord } from "../../std/values.ts";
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
import { deleteChat, fork, type Project, serializedMessage, steer } from "../project.ts";
import { type AppContext, folderRefusal, outsideHome } from "../projects.ts";
import type { Answer } from "../subagents.ts";

type ChatDependencies = Pick<
  AppContext,
  "projects" | "auth" | "apps" | "nothing" | "meter" | "luxebots"
>;

type DependencyHandler = (
  dependencies: ChatDependencies,
  request: Req,
  response: ServerResponse,
) => Promise<void>;

type ProjectHandler = (project: Project, request: Req, response: ServerResponse) => Promise<void>;

type MessageKind = "steer" | "follow_up";
type MessageMode = "one" | "analysis" | "team";
type MessagePlace = "copy" | "folder";
type AgentVerb = "stop" | "steer" | "revive";

interface Refusal {
  readonly error: string;
  readonly status: 400 | 409 | 413;
}

interface LobbyMessage {
  readonly text: string;
  readonly chat: string;
  readonly clientId: string;
  readonly kind: MessageKind;
  readonly images: Attachment[];
  readonly mode: MessageMode | undefined;
  readonly agent: SingleAgent | undefined;
  readonly place: MessagePlace | undefined;
  readonly squad: SquadKind;
  readonly about: PdfSpot | undefined;
  readonly model: string | null;
  readonly effort: ReturnType<typeof asEffort> | typeof AUTO;
}

interface AgentTarget {
  readonly project: Project;
  readonly channel: string;
  readonly id: string;
  readonly text: string;
  readonly kit: ChatDependencies["nothing"];
}

const MAX_UNREAD_MESSAGES: number = 10_000;
const MIN_SEARCH_LENGTH: number = 2;
const MAX_ATTACHMENT_NAME_LENGTH: number = 200;
const MAX_THREAD_LENGTH: number = 64;
const MAX_FILE_LENGTH: number = 1000;
const MAX_QUOTE_LENGTH: number = 12_000;
const MAX_LABEL_LENGTH: number = 200;
const MAX_MARKS: number = 1000;
const BOX_LENGTH: number = 4;
const MARK_LENGTH: number = 5;
const BYTES_PER_MEGABYTE: number = 1024 * 1024;
const TOO_LARGE: string = `an image is over ${MAX_IMAGE_BYTES / BYTES_PER_MEGABYTE} MB, or a PDF over ${MAX_PDF_BYTES / BYTES_PER_MEGABYTE} MB`;

function modelIn(pick: unknown): string | null {
  return typeof pick === "string" && pick !== "" ? pick : null;
}

function attachmentOf(raw: unknown): Attachment | null {
  if (!isRecord(raw) || typeof raw.data !== "string") return null;
  const mediaType = raw.mediaType === PDF ? PDF : asImageType(raw.mediaType);
  if (mediaType === null) return null;
  if (mediaType !== PDF) return { mediaType, data: raw.data };
  const name = typeof raw.name === "string" ? raw.name.slice(-MAX_ATTACHMENT_NAME_LENGTH) : "";
  return { mediaType, data: raw.data, name: name || "document.pdf" };
}

function isTooLarge(attachment: Attachment): boolean {
  const maxBytes = attachment.mediaType === PDF ? MAX_PDF_BYTES : MAX_IMAGE_BYTES;
  return Buffer.byteLength(attachment.data, "base64") > maxBytes;
}

function parseAttachments(raw: unknown): { images: Attachment[] } | Refusal {
  if (raw === undefined) return { images: [] };
  if (!Array.isArray(raw) || raw.length > MAX_ATTACHMENTS)
    return { error: `images: at most ${MAX_ATTACHMENTS}`, status: 400 };
  const images: Attachment[] = [];
  for (const each of raw) {
    const attachment = attachmentOf(each);
    if (attachment === null) return { error: "images: a png, jpeg, gif, webp or pdf", status: 400 };
    images.push(attachment);
  }
  return images.some(isTooLarge) ? { error: TOO_LARGE, status: 413 } : { images };
}

function isShare(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1;
}

function isBox(value: unknown): value is PdfSpot["box"] {
  return Array.isArray(value) && value.length === BOX_LENGTH && value.every(isShare);
}

function isMark(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== MARK_LENGTH) return false;
  const [page, ...box] = value;
  return Number.isInteger(page) && page > 0 && box.every(isShare);
}

function isMarks(value: unknown): value is PdfSpot["marks"] {
  return Array.isArray(value) && value.length <= MAX_MARKS && value.every(isMark);
}

function isPageNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function isAround(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === "string" && value.length <= MAX_QUOTE_LENGTH);
}

function isTextUpTo(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length <= maxLength;
}

function parsePdfSpot(raw: unknown): PdfSpot | undefined {
  if (!isRecord(raw)) return undefined;
  const { thread, file, page, box, label, quote, marks, around } = raw;
  if (!isTextUpTo(thread, MAX_THREAD_LENGTH) || thread === "") return undefined;
  if (!isTextUpTo(file, MAX_FILE_LENGTH) || typeof label !== "string") return undefined;
  if (!isTextUpTo(quote, MAX_QUOTE_LENGTH) || !isAround(around)) return undefined;
  if (!isPageNumber(page) || !isBox(box)) return undefined;
  if (marks !== undefined && !isMarks(marks)) return undefined;
  return {
    thread,
    file,
    page,
    box,
    label: label.slice(0, MAX_LABEL_LENGTH),
    quote,
    ...(marks !== undefined && { marks }),
    ...(around !== undefined && { around }),
  };
}

function chatOf(apps: ChatDependencies["apps"], body: Json): string {
  const chat = field(body, "chat");
  return chatSource(chat, apps.keys()) ? chat : "";
}

function isMessageKind(value: unknown): value is MessageKind {
  return value === "steer" || value === "follow_up";
}

function isOptionalMode(value: unknown): value is MessageMode | undefined {
  return value === undefined || value === "one" || value === "analysis" || value === "team";
}

function isOptionalAgent(value: unknown): value is SingleAgent | undefined {
  return (
    value === undefined || (typeof value === "string" && Object.hasOwn(SINGLE_AGENT_TRAITS, value))
  );
}

function isOptionalPlace(value: unknown): value is MessagePlace | undefined {
  return value === undefined || value === "copy" || value === "folder";
}

function isOptionalSquad(value: unknown): value is SquadKind | undefined {
  return value === undefined || value === "software" || value === "research";
}

function badMessage(error: string): Refusal {
  return { error, status: 400 };
}

type Workers = Pick<LobbyMessage, "mode" | "agent" | "place" | "squad">;

function parseWorkers(body: Json): Workers | Refusal {
  const { mode, place, agent, squad } = body;
  if (!isOptionalMode(mode)) return badMessage('mode must be "one", "analysis" or "team"');
  if (!isOptionalAgent(agent))
    return badMessage(`agent must be one of ${Object.keys(SINGLE_AGENT_TRAITS).join(", ")}`);
  if (agent !== undefined && mode !== "one") return badMessage('agent goes with mode "one"');
  if (!isOptionalPlace(place)) return badMessage('place must be "copy" or "folder"');
  if (!isOptionalSquad(squad)) return badMessage('squad must be "software" or "research"');
  return { mode, agent, place, squad: squad ?? "software" };
}

function parseLobbyMessage(apps: ChatDependencies["apps"], body: Json): LobbyMessage | Refusal {
  if (typeof body.text !== "string") return badMessage("text must be a string");
  const text = body.text.trim();
  const kind = body.kind ?? "steer";
  if (!isMessageKind(kind)) return badMessage('kind must be "steer" or "follow_up"');
  const attachments = parseAttachments(body.images);
  if ("error" in attachments) return attachments;
  const workers = parseWorkers(body);
  if ("error" in workers) return workers;
  const about = parsePdfSpot(body.about);
  if (body.about !== undefined && about === undefined)
    return badMessage("about must be a part of a PDF");
  const { images } = attachments;
  if (text === "" && images.length === 0)
    return badMessage("a message needs text, an image or a PDF");
  return {
    text,
    chat: chatOf(apps, body),
    clientId: field(body, "id"),
    kind,
    images,
    ...workers,
    about,
    model: modelIn(body.model),
    effort: body.effort === AUTO ? AUTO : asEffort(body.effort),
  };
}

function sendRefusal(response: ServerResponse, refusal: Refusal): void {
  sendJson(response, { error: refusal.error }, refusal.status);
}

async function runSlashCommand(
  { nothing }: ChatDependencies,
  project: Project,
  message: LobbyMessage,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  if (message.images.length > 0)
    return sendRefusal(response, badMessage("a command takes no image and no PDF"));
  const host = request.header("host");
  await project.commands.run(message.text, {
    chat: message.chat,
    kit: nothing,
    admin: request.user.admin,
    via: request.via ?? "web",
    origin: host === "" ? undefined : `${request.scheme}://${host}`,
  });
  sendJson(response, { ok: true });
}

async function lobbyRefusal(
  { auth }: ChatDependencies,
  project: Project,
  { mode }: LobbyMessage,
): Promise<Refusal | null> {
  if (!(await auth.loggedIn())) {
    const problem = await auth.cli.problem();
    return { error: problem?.text ?? "not logged in: type /login", status: 409 };
  }
  if (mode === "team" && !project.orch.flowsOn) return { error: FLOWS_OFF, status: 409 };
  return null;
}

async function chooseCopy(project: Project, message: LobbyMessage): Promise<Refusal | null> {
  const { copies } = project;
  if (copies === null || !(await copies.can())) {
    const error = "this folder is no git repository with a commit in it: a task has no copy of it";
    return { error, status: 409 };
  }
  copies.choose(message.chat, message.text);
  return null;
}

function queueFollowUp(
  _dependencies: ChatDependencies,
  project: Project,
  { chat, clientId, text, images, model, effort, about }: LobbyMessage,
): void {
  project.queue.add(chat, {
    id: clientId === "" ? randomUUID() : clientId,
    text,
    images,
    model,
    effort,
    ...(about ? { about } : {}),
  });
}

function steerTurn(
  { nothing }: ChatDependencies,
  project: Project,
  { chat, clientId, text, images, model, effort, mode, agent, squad, about }: LobbyMessage,
): void {
  const identity = clientId === "" ? {} : { id: clientId };
  steer(project, chat, text, {
    chat,
    model,
    effort,
    kit: nothing,
    images,
    mode,
    agent,
    squad,
    about,
    ...identity,
  });
}

const DELIVERIES: Record<
  MessageKind,
  (dependencies: ChatDependencies, project: Project, message: LobbyMessage) => void
> = { steer: steerTurn, follow_up: queueFollowUp };

function wantsCopy({ place, agent = "software-engineer" }: LobbyMessage): boolean {
  return place === "copy" && SINGLE_AGENT_TRAITS[agent].ownCopy;
}

async function postLobbyMessage(
  dependencies: ChatDependencies,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  const project = dependencies.projects.forRequest(request);
  const message = parseLobbyMessage(dependencies.apps, await request.json());
  if ("error" in message) return sendRefusal(response, message);
  if (message.text.startsWith("/"))
    return runSlashCommand(dependencies, project, message, request, response);
  const refusal =
    (await lobbyRefusal(dependencies, project, message)) ??
    (wantsCopy(message) ? await chooseCopy(project, message) : null);
  if (refusal !== null) return sendRefusal(response, refusal);
  DELIVERIES[message.kind](dependencies, project, message);
  sendJson(response, { ok: true });
}

async function status(
  { projects, auth, meter, luxebots }: ChatDependencies,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  const project = projects.forRequest(request);
  const [claude, loggedIn, copies] = await Promise.all([
    auth.cli.view(),
    auth.loggedIn(),
    project.copies?.can() ?? false,
  ]);
  const body: StatusBody = {
    loggedIn,
    rateLimit: meter.quota(),
    project: projects.label(project),
    projects: projects.workspacesOf(project.user),
    user: request.user.name,
    admin: request.user.admin,
    hasRoutines: project.routines !== null,
    preview: projects.remote
      ? null
      : (loadOrNone(project.repo, { refusal: project.trust.refusal })?.staging?.url ?? null),
    setup: claude.problem,
    hasUpdates: request.user.admin && (claude.newer !== null || luxebots().newer !== null),
    email: request.user.admin ? auth.email() : "",
    isTeamEnabled: project.orch.flowsOn,
    approval: project.settings.approval(),
    canUseCopies: copies,
    host: hostname(),
  };
  sendJson(response, body);
}

async function projectList(
  { projects }: ChatDependencies,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  sendJson(response, projects.list(request.user.name));
}

function workspaceIn(
  projects: ChatDependencies["projects"],
  user: string,
  asked: string,
): { workspace: string } | { error: string } {
  if (projects.remote) {
    return projects.workspacesOf(user).includes(asked)
      ? { workspace: asked }
      : { error: `unknown workspace: ${asked}` };
  }
  const why = folderRefusal(asked);
  return why === null ? { workspace: resolveReal(asked) } : { error: why };
}

async function switchProject(
  { projects }: ChatDependencies,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  const user = request.user.name;
  const asked = field(await request.json(), "repo")
    .trim()
    .replace(/^"(.*)"$/, "$1");
  const picked = workspaceIn(projects, user, asked);
  if ("error" in picked) return sendJson(response, { error: picked.error }, 400);
  const project = projects.projectOf(user, picked.workspace);
  projects.showInWebUi(project, projects.builtFor(request));
  sendJson(response, { ok: true, repo: projects.label(project) });
}

function sendDone(response: ServerResponse, why: string | null): void {
  sendJson(response, why === null ? { ok: true } : { error: why }, why === null ? 200 : 409);
}

async function removeProject(
  { projects }: ChatDependencies,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  sendDone(response, projects.remove(field(await request.json(), "repo")));
}

async function channelLog(project: Project, request: Req, response: ServerResponse): Promise<void> {
  sendJson(response, project.log.load(request.query.get("channel") ?? ""));
}

async function chatList(
  { apps, projects }: ChatDependencies,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  const project = projects.forRequest(request);
  const rows: ChatListing[] = project.log.chats(apps.keys()).map((chat) => ({
    ...chat,
    running: project.lobby.running(chat.id),
    copy: project.copies?.view(chat.id) ?? undefined,
    analysis: project.analyses.has(chat.id) || undefined,
    agent: project.picks.agentOf(chat.id) ?? undefined,
  }));
  sendJson(response, rows);
}

async function search(project: Project, request: Req, response: ServerResponse): Promise<void> {
  const words = (request.query.get("q") ?? "").trim();
  sendJson(response, [...words].length >= MIN_SEARCH_LENGTH ? project.log.search(words) : []);
}

async function jobs(project: Project, _request: Req, response: ServerResponse): Promise<void> {
  const body: JobsBody = { jobs: project.channels.jobs() };
  sendJson(response, body);
}

async function stream(
  { projects }: ChatDependencies,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  const project = projects.forRequest(request);
  const { channels } = project;
  const opening: ChannelMessage = { type: "project", channel: "", repo: projects.label(project) };
  const subscription = channels.subscribe();
  subscription.boundTo(MAX_UNREAD_MESSAGES, () => {
    channels.unsubscribe(subscription);
    response.destroy();
  });
  await sse(response, async function* (signal: AbortSignal) {
    try {
      yield serializedMessage(opening);
      for (;;) yield serializedMessage(await subscription.get(signal));
    } finally {
      channels.unsubscribe(subscription);
    }
  });
}

async function stop(
  { apps, projects }: ChatDependencies,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  const { lobby, queue, steering } = projects.forRequest(request);
  const chat = chatOf(apps, await request.json());
  const unreadSteers = steering.unread(chat);
  const followUps: QueuedMessage[] = queue
    .drain(chat)
    .map(({ id, text, images }) => ({ id, text, images }));
  const body: StopBody = { stopped: lobby.stop(chat), back: unreadSteers, followUps };
  sendJson(response, body);
}

async function queues(project: Project, _request: Req, response: ServerResponse): Promise<void> {
  sendJson(response, project.queue.all());
}

async function queueNext(
  { apps, projects }: ChatDependencies,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  projects.forRequest(request).queue.next(chatOf(apps, await request.json()));
  sendJson(response, { ok: true });
}

async function queueTake(
  { apps, projects }: ChatDependencies,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  const body = await request.json();
  const item = projects.forRequest(request).queue.take(chatOf(apps, body), field(body, "id"));
  sendJson(response, { item: item && { id: item.id, text: item.text, images: item.images } });
}

async function withdraw(
  { apps, projects }: ChatDependencies,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  const body = await request.json();
  const { steering } = projects.forRequest(request);
  sendJson(response, { removed: steering.withdraw(chatOf(apps, body), field(body, "id")) });
}

const AGENT_ACTIONS: Record<AgentVerb, (target: AgentTarget) => Answer | Promise<Answer>> = {
  stop: ({ project, channel, id }: AgentTarget): Answer | Promise<Answer> =>
    project.subagents.stop(channel, id),
  steer: ({ project, channel, id, text, kit }: AgentTarget): Answer | Promise<Answer> =>
    project.subagents.steer(channel, id, text, kit),
  revive: ({ project, channel, id, text, kit }: AgentTarget): Answer | Promise<Answer> =>
    project.subagents.revive(channel, id, text, kit),
};

function agentHandler(verb: AgentVerb): DependencyHandler {
  return async (
    { apps, projects, nothing }: ChatDependencies,
    request: Req,
    response: ServerResponse,
  ): Promise<void> => {
    const body = await request.json();
    const channel = field(body, "channel");
    const id = field(body, "id");
    const text = field(body, "text").trim();
    if (id === "") throw new BadRequest("id must be a non-empty string");
    if (verb !== "stop" && text === "") throw new BadRequest("text must be a non-empty string");
    const project = projects.forRequest(request);
    const isChat = chatSource(channel, apps.keys()) !== null;
    if (!isChat && verb !== "stop") {
      const error = "a feature's task takes no words: stop it, or reject at its gate";
      return sendJson(response, { error }, 409);
    }
    const answer = isChat
      ? await AGENT_ACTIONS[verb]({ project, channel, id, text, kit: nothing })
      : project.subagents.stopTask(channel, id);
    const reply = answer.ok ? { ok: true, note: answer.note } : { error: answer.note };
    sendJson(response, reply, answer.ok ? 200 : 409);
  };
}

async function forkChat(project: Project, request: Req, response: ServerResponse): Promise<void> {
  const body = await request.json();
  const row = body.message;
  if (typeof row !== "number" || !Number.isInteger(row)) {
    return sendJson(response, { error: "message must be a log row id" }, 400);
  }
  try {
    sendJson(response, await fork(project, field(body, "channel"), row));
  } catch (error) {
    if (!(error instanceof ForkRefused)) throw error;
    sendJson(response, { error: error.message }, 409);
  }
}

async function removeChat(
  { apps, projects }: ChatDependencies,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  const { chat } = await request.json();
  if (typeof chat !== "string" || chatSource(chat, apps.keys()) === null) {
    throw new BadRequest(`no task: ${chat}`);
  }
  sendDone(response, await deleteChat(projects.forRequest(request), chat));
}

async function files(project: Project, request: Req, response: ServerResponse): Promise<void> {
  const words = (request.query.get("q") ?? "").trim();
  const found = await searchFiles(project.repo, words);
  sendJson(response, outsideHome(project.repo, found));
}

export function chatRoutes(dependencies: ChatDependencies): HttpRoute[] {
  const using =
    (handler: DependencyHandler): RouteHandler =>
    (request: Req, response: ServerResponse): Promise<void> =>
      handler(dependencies, request, response);
  const inProject =
    (handler: ProjectHandler): RouteHandler =>
    (request: Req, response: ServerResponse): Promise<void> =>
      handler(dependencies.projects.forRequest(request), request, response);
  const agent = (verb: AgentVerb): RouteHandler => adminOnly(using(agentHandler(verb)));

  return [
    [["GET"], /^\/api\/log$/, inProject(channelLog)],
    [["GET"], /^\/api\/status$/, using(status)],
    [["POST"], /^\/api\/project$/, using(switchProject)],
    [["GET"], /^\/api\/projects$/, using(projectList)],
    [["POST"], /^\/api\/projects\/remove$/, using(removeProject)],
    [["POST"], /^\/api\/lobby$/, using(postLobbyMessage)],
    [["POST"], /^\/api\/lobby\/stop$/, using(stop)],
    [["POST"], /^\/api\/lobby\/withdraw$/, using(withdraw)],
    [["GET"], /^\/api\/queues$/, inProject(queues)],
    [["POST"], /^\/api\/queue\/next$/, using(queueNext)],
    [["POST"], /^\/api\/queue\/take$/, using(queueTake)],
    [["GET"], /^\/api\/chats$/, using(chatList)],
    [["POST"], /^\/api\/chats\/fork$/, inProject(forkChat)],
    [["POST"], /^\/api\/chats\/delete$/, using(removeChat)],
    [["GET"], /^\/api\/files$/, inProject(files)],
    [["GET"], /^\/api\/jobs$/, inProject(jobs)],
    [["POST"], /^\/api\/agents\/stop$/, agent("stop")],
    [["POST"], /^\/api\/agents\/steer$/, agent("steer")],
    [["POST"], /^\/api\/agents\/revive$/, agent("revive")],
    [["GET"], /^\/api\/search$/, inProject(search)],
    [["GET"], /^\/api\/stream$/, using(stream)],
  ];
}
