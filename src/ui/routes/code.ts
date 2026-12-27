/** What the Files pane reads and saves: the files of the folder the open chat works in. */
import type { ServerResponse } from "node:http";
import type { CodeBody, CodeFileBody } from "../../core/wire.ts";
import { readSource, saveSource } from "../../repo/files.ts";
import { files } from "../../repo/repo.ts";
import { isDir } from "../../std/compat.ts";
import { type Req, type Route, type RouteHandler, sendJson } from "../http.ts";
import type { Server } from "../projects.ts";

export function codeRoutes(s: Pick<Server, "projects">): Route[] {
  /** `fn` with the folder `?chat=` works in: its copy of the code once that is made, else the project's own (`copy` false). */
  const inFolder =
    (fn: (req: Req, res: ServerResponse, root: string, copy: boolean) => Promise<void>) =>
    async (...[req, res]: Parameters<RouteHandler>): Promise<void> => {
      const { copies, repo } = s.projects.of(req);
      // a company server's repo is on its user's machine
      if (copies === null) return sendJson(res, { error: "The code is not on this server." }, 404);
      const at = copies.where(req.query.get("chat") ?? "");
      const copy = at !== repo && isDir(at);
      return fn(req, res, copy ? at : repo, copy);
    };
  const missing = (res: ServerResponse, file: string) =>
    sendJson(res, { error: `There is no file ${file} here.` }, 404);

  const list = inFolder(async (_req, res, root, copy) => {
    const body: CodeBody = { files: await files(root), copy };
    sendJson(res, body);
  });

  const read = inFolder(async (req, res, root) => {
    const file = req.query.get("file") ?? "";
    const body: CodeFileBody | null = await readSource(root, file);
    if (body === null) return missing(res, file);
    sendJson(res, body);
  });

  /** 409: the file is not as the human opened it. */
  const save = inFolder(async (req, res, root) => {
    const file = req.query.get("file") ?? "";
    const { text, base } = await req.json();
    if (typeof text !== "string" || typeof base !== "string")
      return sendJson(res, { error: "text and base must be strings" }, 400);
    const done = await saveSource(root, file, text, base);
    if (done === "none") return missing(res, file);
    if (done === "stale") return sendJson(res, { error: "changed since you opened it" }, 409);
    sendJson(res, { ok: true, hash: done.hash });
  });

  return [
    [["GET"], /^\/api\/code$/, list],
    [["GET"], /^\/api\/code\/file$/, read],
    [["PUT"], /^\/api\/code\/file$/, save],
  ];
}
