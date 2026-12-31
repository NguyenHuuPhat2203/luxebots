import { statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import type { CodeBody, CodeFileBody, ErdBody, SummaryBody, TableBody } from "../../core/wire.ts";
import { erd } from "../../repo/erd.ts";
import {
  deleteFile,
  type FileOutcome,
  locate,
  makeFile,
  readSource,
  renameFile,
  saveSource,
  shownFiles,
} from "../../repo/files.ts";
import { SQLITE_FILE, shapeOf } from "../../repo/sqlite.ts";
import { summaryOf } from "../../repo/summary.ts";
import { readTable, TABLE_FILE } from "../../repo/tables.ts";
import { errorText } from "../../std/errors.ts";
import { isDir } from "../../std/files.ts";
import type { Json } from "../../std/values.ts";
import {
  field,
  type HttpRoute,
  type Req,
  type RouteHandler,
  SANDBOXED_CSP,
  sendFile,
  sendJson,
} from "../http.ts";
import type { Project } from "../project.ts";
import { type AppContext, isPrivateToHome, outsideHome } from "../projects.ts";

const MAX_TABLE_ROWS: number = 500;
const DEFAULT_TABLE_ROWS: number = 100;
const PICTURE_OR_PDF: RegExp = /\.(png|jpe?g|gif|webp|svg|pdf)$/i;
const PDF_FILE: RegExp = /\.pdf$/i;

interface ChatFolder {
  readonly project: Project;
  readonly root: string;
  readonly isCopy: boolean;
}

type FolderHandler = (request: Req, response: ServerResponse, folder: ChatFolder) => Promise<void>;

function isFileBusy(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EBUSY";
}

function isHidden(root: string, file: string): boolean {
  return isPrivateToHome(path.join(root, file));
}

function withChatFolder(projects: AppContext["projects"], handler: FolderHandler): RouteHandler {
  return async (request: Req, response: ServerResponse): Promise<void> => {
    const project = projects.forRequest(request);
    const { copies, repo } = project;
    if (copies === null)
      return sendJson(response, { error: "The code is not on this server." }, 404);
    const copyPath = copies.where(request.query.get("chat") ?? "");
    const isCopy = copyPath !== repo && isDir(copyPath);
    const root = isCopy ? copyPath : repo;
    const file = queriedFile(request);
    if (file !== "" && isHidden(root, file)) return sendMissing(response, file);
    try {
      await handler(request, response, { project, root, isCopy });
    } catch (error) {
      if (!isFileBusy(error) || response.headersSent) throw error;
      const busy = "Another program has this file open. Close it there first.";
      sendJson(response, { error: busy }, 423);
    }
  };
}

function sendMissing(response: ServerResponse, file: string): void {
  sendJson(response, { error: `There is no file ${file} here.` }, 404);
}

function queriedFile(request: Req): string {
  return request.query.get("file") ?? "";
}

async function list(
  _request: Req,
  response: ServerResponse,
  { root, isCopy }: ChatFolder,
): Promise<void> {
  const body: CodeBody = { files: outsideHome(root, await shownFiles(root)), copy: isCopy };
  sendJson(response, body);
}

async function read(request: Req, response: ServerResponse, { root }: ChatFolder): Promise<void> {
  const file = queriedFile(request);
  const body: CodeFileBody | null = await readSource(root, file);
  if (body === null) return sendMissing(response, file);
  sendJson(response, body);
}

async function table(request: Req, response: ServerResponse, { root }: ChatFolder): Promise<void> {
  const file = queriedFile(request);
  const from = Number(request.query.get("from") ?? 0);
  const count = Number(request.query.get("count") ?? DEFAULT_TABLE_ROWS);
  if (!Number.isInteger(from) || from < 0 || !Number.isInteger(count) || count < 1)
    return sendJson(response, { error: "from and count must be whole numbers" }, 400);
  const location = TABLE_FILE.test(file) ? await locate(root, file) : null;
  if (location === null) return sendMissing(response, file);
  const rows = await readTable(location, {
    from,
    count: Math.min(count, MAX_TABLE_ROWS),
    sheet: request.query.get("sheet") ?? "",
  });
  const body: TableBody = typeof rows === "string" ? { why: rows } : { ...rows, from };
  sendJson(response, body);
}

async function summary(
  request: Req,
  response: ServerResponse,
  { root }: ChatFolder,
): Promise<void> {
  const file = queriedFile(request);
  const location = TABLE_FILE.test(file) ? await locate(root, file) : null;
  if (location === null) return sendMissing(response, file);
  const left = new AbortController();
  response.once("close", () => left.abort());
  let body: SummaryBody | { why: string };
  try {
    const columns = await summaryOf(location, request.query.get("sheet") ?? "", left.signal);
    body = typeof columns === "string" ? { why: columns } : columns;
  } catch (error) {
    if (left.signal.aborted) return;
    body = { why: errorText(error) };
  }
  sendJson(response, body);
}

async function drawErd(
  request: Req,
  response: ServerResponse,
  { project, root }: ChatFolder,
): Promise<void> {
  const file = queriedFile(request);
  const location = SQLITE_FILE.test(file) ? await locate(root, file) : null;
  if (location === null) return sendMissing(response, file);
  const tables = await shapeOf(location);
  if (typeof tables === "string") return sendJson(response, { error: tables }, 409);
  const { source, keysOnly } = erd(tables);
  const title = `ERD of ${path.basename(file)}${keysOnly ? ", keys only" : ""}`;
  const chat = request.query.get("chat") ?? "";
  const body: ErdBody = { url: project.canvas.draw(chat, title, source, file) };
  sendJson(response, body);
}

async function picture(
  request: Req,
  response: ServerResponse,
  { root }: ChatFolder,
): Promise<void> {
  const file = queriedFile(request);
  const location = PICTURE_OR_PDF.test(file) ? await locate(root, file) : null;
  if (location === null) return sendMissing(response, file);
  const { size, mtimeMs } = statSync(location);
  sendFile(response, location, {
    "cache-control": "no-cache",
    etag: `"${size}-${mtimeMs}"`,
    "x-content-type-options": "nosniff",
    ...(PDF_FILE.test(file) ? {} : { "content-security-policy": SANDBOXED_CSP }),
  });
}

async function save(request: Req, response: ServerResponse, { root }: ChatFolder): Promise<void> {
  const file = queriedFile(request);
  const { text, base } = await request.json();
  if (typeof text !== "string" || typeof base !== "string")
    return sendJson(response, { error: "text and base must be strings" }, 400);
  const saved = await saveSource({ root, file, text, base });
  if (saved === "none") return sendMissing(response, file);
  if (saved === "stale") return sendJson(response, { error: "changed since you opened it" }, 409);
  sendJson(response, { ok: true, hash: saved.hash });
}

interface FileRequest {
  readonly root: string;
  readonly file: string;
  readonly body: Json;
}

type FileActOutcome = FileOutcome | null;
type FileAct = (request: FileRequest) => Promise<FileActOutcome>;

const FILE_ACTS: ReadonlyMap<unknown, FileAct> = new Map<unknown, FileAct>([
  ["create", ({ root, file }: FileRequest): Promise<FileActOutcome> => makeFile(root, file)],
  [
    "rename",
    ({ root, file, body }: FileRequest): Promise<FileActOutcome> =>
      renameFile(root, file, field(body, "to")),
  ],
  ["delete", ({ root, file }: FileRequest): Promise<FileActOutcome> => deleteFile(root, file)],
]);

async function act(request: Req, response: ServerResponse, { root }: ChatFolder): Promise<void> {
  const body = await request.json();
  const file = field(body, "file");
  const run = FILE_ACTS.get(body.do);
  if (run === undefined)
    return sendJson(response, { error: 'do must be "create", "rename" or "delete"' }, 400);
  const hidden = [file, field(body, "to")].find((name) => name !== "" && isHidden(root, name));
  if (hidden !== undefined) return sendMissing(response, hidden);
  const outcome = await run({ root, file, body });
  if (outcome === null) return sendMissing(response, file);
  if ("why" in outcome) return sendJson(response, { error: outcome.why }, 409);
  sendJson(response, outcome);
}

export function codeRoutes({ projects }: Pick<AppContext, "projects">): HttpRoute[] {
  const inFolder = (handler: FolderHandler): RouteHandler => withChatFolder(projects, handler);
  return [
    [["GET"], /^\/api\/code$/, inFolder(list)],
    [["GET"], /^\/api\/code\/file$/, inFolder(read)],
    [["PUT"], /^\/api\/code\/file$/, inFolder(save)],
    [["POST"], /^\/api\/code\/file$/, inFolder(act)],
    [["GET"], /^\/api\/code\/table$/, inFolder(table)],
    [["GET"], /^\/api\/code\/summary$/, inFolder(summary)],
    [["POST"], /^\/api\/code\/erd$/, inFolder(drawErd)],
    [["GET"], /^\/api\/code\/picture$/, inFolder(picture)],
  ];
}
