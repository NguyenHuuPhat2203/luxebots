/** What the agents remember about the project on screen: the graph's facts and the auto memory's files. */
import { statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { memoryFiles } from "../../core/home.ts";
import { hash, OUTSIDE } from "../../core/notes_journal.ts";
import type { MemoryBody, NoteVersion } from "../../core/wire.ts";
import type { WriteOutcome } from "../../memory/index.ts";
import { readText } from "../../std/compat.ts";
import { BadRequest, field, type HttpRoute, type Req, sendJson } from "../http.ts";
import type { Project } from "../project.ts";
import type { Server } from "../projects.ts";

/** What a fact route answers: 404 for a fact that is not there, else the graph's own words. */
function factAnswer(res: ServerResponse, outcome: WriteOutcome): void {
  if (outcome.id === null) sendJson(res, { error: outcome.text }, 404);
  else sendJson(res, { ok: true, said: outcome.text });
}

export function memoryRoutes(s: Pick<Server, "projects">): HttpRoute[] {
  const cur = (req: Req): Project => s.projects.of(req);

  /**
   * What the agents remember about this project: the graph's facts, newest first, and
   * the auto memory's files (`MEMORY.md` first, then by name).
   */
  async function memory(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    p.journal.sync(OUTSIDE); // what an agent or a hand changed since the last look is in the journal before it is shown
    const body: MemoryBody = {
      facts: p.memory.human.list(),
      files: memoryFiles(p.repo).map((f) => {
        const text = readText(f);
        return {
          name: path.basename(f),
          text,
          updated: statSync(f).mtimeMs / 1000,
          hash: hash(text),
        };
      }),
    };
    sendJson(res, body);
  }

  async function factForget(req: Req, res: ServerResponse): Promise<void> {
    const fact = Number(req.params.id);
    let why = "";
    try {
      why = field(await req.json(), "why"); // the reason is optional: no body is no reason
    } catch (e) {
      if (!(e instanceof BadRequest)) throw e;
    }
    factAnswer(res, cur(req).memory.human.forget(fact, why));
  }

  async function factDelete(req: Req, res: ServerResponse): Promise<void> {
    factAnswer(res, cur(req).memory.human.rm(Number(req.params.id)));
  }

  /** 409: the note is not as the human opened it; the answer carries what it is now. */
  function stale(res: ServerResponse, p: Project, name: string): void {
    const file = memoryFiles(p.repo).find((f) => path.basename(f) === name);
    const text = file === undefined ? null : readText(file);
    const current = text === null ? null : hash(text);
    sendJson(res, { error: "changed since you opened it", text, hash: current }, 409);
  }

  async function memoryPut(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    const body = await req.json();
    const { name } = req.params;
    if (typeof body.text !== "string") return sendJson(res, { error: "bad memory file text" }, 400);
    const base = typeof body.base === "string" ? body.base : null; // none: the note was not there
    const done = p.journal.write(name, body.text, base);
    if (done === "bad") return sendJson(res, { error: "bad memory file name" }, 400);
    if (done === "stale") return stale(res, p, name);
    sendJson(res, { ok: true });
  }

  async function memoryDelete(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    const { name } = req.params;
    const done = p.journal.remove(name, req.query.get("base") ?? "");
    if (done === "bad") return sendJson(res, { error: "bad memory file name" }, 400);
    if (done === "missing") return sendJson(res, { error: "no such memory file" }, 404);
    if (done === "stale") return stale(res, p, name);
    sendJson(res, { ok: true });
  }

  async function memoryHistory(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    p.journal.sync(OUTSIDE);
    const versions: NoteVersion[] = p.journal.history(req.params.name);
    sendJson(res, versions);
  }

  async function memoryRestore(req: Req, res: ServerResponse): Promise<void> {
    const n = (await req.json()).n;
    if (typeof n !== "number" || !cur(req).journal.restore(req.params.name, n)) {
      return sendJson(res, { error: "no such version of this memory file" }, 404);
    }
    sendJson(res, { ok: true });
  }

  return [
    [["GET"], /^\/api\/memory$/, memory],
    [["POST"], /^\/api\/memory\/facts\/(?<id>[0-9]+)\/forget$/, factForget],
    [["DELETE"], /^\/api\/memory\/facts\/(?<id>[0-9]+)$/, factDelete],
    [["GET"], /^\/api\/memory\/(?<name>[^/]+)\/history$/, memoryHistory],
    [["POST"], /^\/api\/memory\/(?<name>[^/]+)\/restore$/, memoryRestore],
    [["PUT"], /^\/api\/memory\/(?<name>.*)$/s, memoryPut],
    [["DELETE"], /^\/api\/memory\/(?<name>.*)$/s, memoryDelete],
  ];
}
