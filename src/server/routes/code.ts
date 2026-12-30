/** What the Files pane and the file tabs read, save, make, rename and delete: the files of the folder the open chat works in, a table by its rows. */
import { statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import type { CodeBody, CodeFileBody, ErdBody, SummaryBody, TableBody } from "../../core/wire.ts";
import { erd } from "../../repo/erd.ts";
import {
  deleteFile,
  locate,
  makeFile,
  readSource,
  renameFile,
  saveSource,
  shown,
} from "../../repo/files.ts";
import { SQLITE, shapeOf } from "../../repo/sqlite.ts";
import { summaryOf } from "../../repo/summary.ts";
import { readTable, TABLE } from "../../repo/tables.ts";
import { errorText, isDir } from "../../std/compat.ts";
import { field, type HttpRoute, type Req, type RouteHandler, sendFile, sendJson } from "../http.ts";
import type { Server } from "../projects.ts";
import { SANDBOXED_CSP } from "./canvas.ts";

/** The most rows of a table one request takes. */
const MAX_TABLE_ROWS = 500;

export function codeRoutes(s: Pick<Server, "projects">): HttpRoute[] {
  /** `fn` with the folder `?chat=` works in: its copy of the code once that is made, else the project's own (`copy` false).
   *  423: another program holds the file (Windows). */
  const inFolder =
    (fn: (req: Req, res: ServerResponse, root: string, copy: boolean) => Promise<void>) =>
    async (...[req, res]: Parameters<RouteHandler>): Promise<void> => {
      const { copies, repo } = s.projects.of(req);
      // a company server's repo is on its user's machine
      if (copies === null) return sendJson(res, { error: "The code is not on this server." }, 404);
      const at = copies.where(req.query.get("chat") ?? "");
      const copy = at !== repo && isDir(at);
      try {
        await fn(req, res, copy ? at : repo, copy);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EBUSY" || res.headersSent) throw e;
        sendJson(res, { error: "Another program has this file open. Close it there first." }, 423);
      }
    };
  const missing = (res: ServerResponse, file: string) =>
    sendJson(res, { error: `There is no file ${file} here.` }, 404);

  const list = inFolder(async (_req, res, root, copy) => {
    const body: CodeBody = { files: await shown(root), copy };
    sendJson(res, body);
  });

  const read = inFolder(async (req, res, root) => {
    const file = req.query.get("file") ?? "";
    const body: CodeFileBody | null = await readSource(root, file);
    if (body === null) return missing(res, file);
    sendJson(res, body);
  });

  const table = inFolder(async (req, res, root) => {
    const file = req.query.get("file") ?? "";
    const from = Number(req.query.get("from") ?? 0);
    const count = Number(req.query.get("count") ?? 100);
    if (!Number.isInteger(from) || from < 0 || !Number.isInteger(count) || count < 1)
      return sendJson(res, { error: "from and count must be whole numbers" }, 400);
    const at = TABLE.test(file) ? await locate(root, file) : null;
    if (at === null) return missing(res, file);
    const got = await readTable(
      at,
      from,
      Math.min(count, MAX_TABLE_ROWS),
      req.query.get("sheet") ?? "",
    );
    const body: TableBody = typeof got === "string" ? { why: got } : { ...got, from };
    sendJson(res, body);
  });

  /** What the columns of a table hold; the reading ends when nobody waits for it. */
  const summary = inFolder(async (req, res, root) => {
    const file = req.query.get("file") ?? "";
    const at = TABLE.test(file) ? await locate(root, file) : null;
    if (at === null) return missing(res, file);
    const left = new AbortController();
    res.once("close", () => left.abort());
    let body: SummaryBody | { why: string };
    try {
      const got = await summaryOf(at, req.query.get("sheet") ?? "", left.signal);
      body = typeof got === "string" ? { why: got } : got;
    } catch (e) {
      if (left.signal.aborted) return;
      body = { why: errorText(e) };
    }
    sendJson(res, body);
  });

  /** The ERD of a database goes on the Canvas of `?chat=`. 409: it could not be drawn, and why. */
  const draw = inFolder(async (req, res, root) => {
    const file = req.query.get("file") ?? "";
    const at = SQLITE.test(file) ? await locate(root, file) : null;
    if (at === null) return missing(res, file);
    const tables = await shapeOf(at);
    if (typeof tables === "string") return sendJson(res, { error: tables }, 409);
    const { source, keysOnly } = erd(tables);
    const title = `ERD of ${path.basename(file)}${keysOnly ? ", keys only" : ""}`;
    const { canvas } = s.projects.of(req);
    const body: ErdBody = { url: canvas.draw(req.query.get("chat") ?? "", title, source, file) };
    sendJson(res, body);
  });

  /** A picture or a PDF of the repo. Its `etag` changes when the file does. */
  const picture = inFolder(async (req, res, root) => {
    const file = req.query.get("file") ?? "";
    const at = /\.(png|jpe?g|gif|webp|svg|pdf)$/i.test(file) ? await locate(root, file) : null;
    if (at === null) return missing(res, file);
    const { size, mtimeMs } = statSync(at);
    sendFile(res, at, {
      "cache-control": "no-cache",
      etag: `"${size}-${mtimeMs}"`,
      "x-content-type-options": "nosniff",
      // the browser's own reader of PDFs does not open in a sandbox; it runs no script of the page's origin
      ...(/\.pdf$/i.test(file) ? {} : { "content-security-policy": SANDBOXED_CSP }),
    });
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

  /** `FileAct`. 409: it was not done, and why. */
  const act = inFolder(async (req, res, root) => {
    const body = await req.json();
    const file = field(body, "file");
    const done =
      body.do === "create"
        ? await makeFile(root, file)
        : body.do === "rename"
          ? await renameFile(root, file, field(body, "to"))
          : body.do === "delete"
            ? await deleteFile(root, file)
            : undefined;
    if (done === undefined)
      return sendJson(res, { error: 'do must be "create", "rename" or "delete"' }, 400);
    if (done === null) return missing(res, file);
    if ("why" in done) return sendJson(res, { error: done.why }, 409);
    sendJson(res, done);
  });

  return [
    [["GET"], /^\/api\/code$/, list],
    [["GET"], /^\/api\/code\/file$/, read],
    [["PUT"], /^\/api\/code\/file$/, save],
    [["POST"], /^\/api\/code\/file$/, act],
    [["GET"], /^\/api\/code\/table$/, table],
    [["GET"], /^\/api\/code\/summary$/, summary],
    [["POST"], /^\/api\/code\/erd$/, draw],
    [["GET"], /^\/api\/code\/picture$/, picture],
  ];
}
