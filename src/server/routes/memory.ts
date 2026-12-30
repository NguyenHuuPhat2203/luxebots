import { statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { memoryFiles } from "../../core/home.ts";
import { CHANGED_OUTSIDE, noteHash } from "../../core/notes_journal.ts";
import type { MemoryBody, NoteVersion } from "../../core/wire.ts";
import type { WriteOutcome } from "../../memory/index.ts";
import { readText } from "../../std/compat.ts";
import {
  BadRequest,
  field,
  type HttpRoute,
  type Req,
  type RouteHandler,
  sendJson,
} from "../http.ts";
import type { Project } from "../project.ts";
import type { AppContext } from "../projects.ts";

type ProjectHandler = (project: Project, request: Req, response: ServerResponse) => Promise<void>;

const BAD_FILE_NAME: string = "bad memory file name";

function factAnswer(response: ServerResponse, outcome: WriteOutcome): void {
  if (outcome.id === null) sendJson(response, { error: outcome.text }, 404);
  else sendJson(response, { ok: true, said: outcome.text });
}

function memoryNotes(repo: string): MemoryBody["files"] {
  return memoryFiles(repo).map((file) => {
    const text = readText(file);
    return {
      name: path.basename(file),
      text,
      updated: statSync(file).mtimeMs / 1000,
      hash: noteHash(text),
    };
  });
}

async function memory(project: Project, _request: Req, response: ServerResponse): Promise<void> {
  project.journal.sync(CHANGED_OUTSIDE);
  const body: MemoryBody = {
    facts: project.memory.human.list(),
    files: memoryNotes(project.repo),
  };
  sendJson(response, body);
}

async function optionalReason(request: Req): Promise<string> {
  try {
    return field(await request.json(), "why");
  } catch (error) {
    if (!(error instanceof BadRequest)) throw error;
    return "";
  }
}

async function factForget(project: Project, request: Req, response: ServerResponse): Promise<void> {
  const reason = await optionalReason(request);
  factAnswer(response, project.memory.human.forget(Number(request.params.id), reason));
}

async function factDelete(project: Project, request: Req, response: ServerResponse): Promise<void> {
  factAnswer(response, project.memory.human.deleteFact(Number(request.params.id)));
}

function sendStale(response: ServerResponse, repo: string, name: string): void {
  const file = memoryFiles(repo).find((candidate) => path.basename(candidate) === name);
  const text = file === undefined ? null : readText(file);
  const current = text === null ? null : noteHash(text);
  sendJson(response, { error: "changed since you opened it", text, hash: current }, 409);
}

async function memoryPut(project: Project, request: Req, response: ServerResponse): Promise<void> {
  const body = await request.json();
  const { name } = request.params;
  if (typeof body.text !== "string")
    return sendJson(response, { error: "bad memory file text" }, 400);
  const base = typeof body.base === "string" ? body.base : null;
  const outcome = project.journal.write(name, body.text, base);
  if (outcome === "bad") return sendJson(response, { error: BAD_FILE_NAME }, 400);
  if (outcome === "stale") return sendStale(response, project.repo, name);
  sendJson(response, { ok: true });
}

async function memoryDelete(
  project: Project,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  const { name } = request.params;
  const outcome = project.journal.remove(name, request.query.get("base") ?? "");
  if (outcome === "bad") return sendJson(response, { error: BAD_FILE_NAME }, 400);
  if (outcome === "missing") return sendJson(response, { error: "no such memory file" }, 404);
  if (outcome === "stale") return sendStale(response, project.repo, name);
  sendJson(response, { ok: true });
}

async function memoryHistory(
  project: Project,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  project.journal.sync(CHANGED_OUTSIDE);
  const versions: NoteVersion[] = project.journal.history(request.params.name);
  sendJson(response, versions);
}

async function memoryRestore(
  project: Project,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  const version = (await request.json()).n;
  if (typeof version !== "number" || !project.journal.restore(request.params.name, version)) {
    return sendJson(response, { error: "no such version of this memory file" }, 404);
  }
  sendJson(response, { ok: true });
}

export function memoryRoutes({ projects }: Pick<AppContext, "projects">): HttpRoute[] {
  const inProject =
    (handler: ProjectHandler): RouteHandler =>
    (request: Req, response: ServerResponse): Promise<void> =>
      handler(projects.forRequest(request), request, response);
  return [
    [["GET"], /^\/api\/memory$/, inProject(memory)],
    [["POST"], /^\/api\/memory\/facts\/(?<id>[0-9]+)\/forget$/, inProject(factForget)],
    [["DELETE"], /^\/api\/memory\/facts\/(?<id>[0-9]+)$/, inProject(factDelete)],
    [["GET"], /^\/api\/memory\/(?<name>[^/]+)\/history$/, inProject(memoryHistory)],
    [["POST"], /^\/api\/memory\/(?<name>[^/]+)\/restore$/, inProject(memoryRestore)],
    [["PUT"], /^\/api\/memory\/(?<name>.*)$/s, inProject(memoryPut)],
    [["DELETE"], /^\/api\/memory\/(?<name>.*)$/s, inProject(memoryDelete)],
  ];
}
