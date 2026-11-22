/** What the agents remember about the project on screen: the graph's facts and the auto memory's files. */
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { memoryFile, memoryFiles, removeMemoryFile } from "../../home.ts";
import type { Outcome } from "../../memory.ts";
import type { MemoryBody } from "../../wire.ts";
import { BadRequest, field, type Req, type Route, sendJson } from "../http.ts";
import type { Project } from "../project.ts";
import type { Server } from "../projects.ts";

/** A fact the graph has not got: what the fact routes answer 404 to. */
function noFact(fact: number): Outcome {
  return { id: null, done: false, text: `no fact #${fact}` };
}

/** What a fact route answers: 404 for a fact that is not there, else the graph's own words. */
function factAnswer(res: ServerResponse, outcome: Outcome): void {
  if (outcome.id === null) sendJson(res, { error: outcome.text }, 404);
  else sendJson(res, { ok: true, said: outcome.text });
}

export function memoryRoutes(s: Pick<Server, "projects">): Route[] {
  const cur = (req: Req): Project => s.projects.current(req.user.name);

  /**
   * What the agents remember about this project: the graph's facts, newest first, and
   * the auto memory's files (`MEMORY.md` first, then by name).
   */
  async function memory(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    const body: MemoryBody = {
      facts: p.memory ? p.memory.human.facts() : [],
      files: memoryFiles(p.repo).map((f) => ({
        name: path.basename(f),
        text: readFileSync(f, "utf-8").replace(/\r\n?/g, "\n"),
        updated: statSync(f).mtimeMs / 1000,
      })),
    };
    sendJson(res, body);
  }

  async function factForget(req: Req, res: ServerResponse): Promise<void> {
    const g = cur(req).memory;
    const fact = Number(req.params.id);
    let why = "";
    try {
      why = field(await req.json(), "why"); // the reason is optional: no body is no reason
    } catch (e) {
      if (!(e instanceof BadRequest)) throw e;
    }
    factAnswer(res, g ? g.human.forget(fact, why) : noFact(fact));
  }

  async function factDelete(req: Req, res: ServerResponse): Promise<void> {
    const g = cur(req).memory;
    const fact = Number(req.params.id);
    factAnswer(res, g ? g.human.rm(fact) : noFact(fact));
  }

  async function memoryPut(req: Req, res: ServerResponse): Promise<void> {
    const file = memoryFile(cur(req).repo, req.params.name);
    const body = await req.json();
    if (file === null || typeof body.text !== "string") {
      return sendJson(res, { error: "bad memory file name or text" }, 400);
    }
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body.text, "utf-8");
    sendJson(res, { ok: true });
  }

  async function memoryDelete(req: Req, res: ServerResponse): Promise<void> {
    const done = removeMemoryFile(cur(req).repo, req.params.name);
    if (done === "bad") return sendJson(res, { error: "bad memory file name" }, 400);
    if (done === "missing") return sendJson(res, { error: "no such memory file" }, 404);
    sendJson(res, { ok: true });
  }

  return [
    [["GET"], /^\/api\/memory$/, memory],
    [["POST"], /^\/api\/memory\/facts\/(?<id>[0-9]+)\/forget$/, factForget],
    [["DELETE"], /^\/api\/memory\/facts\/(?<id>[0-9]+)$/, factDelete],
    [["PUT"], /^\/api\/memory\/(?<name>.*)$/s, memoryPut],
    [["DELETE"], /^\/api\/memory\/(?<name>.*)$/s, memoryDelete],
  ];
}
