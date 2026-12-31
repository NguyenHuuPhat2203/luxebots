import type { ServerResponse } from "node:http";
import type { GitAct, GitBody, GitRef } from "../../core/wire.ts";
import { movesFiles, runGitAction, UnmergedBranchError } from "../../repo/branches.ts";
import {
  commitDiff,
  isRef,
  listCommits,
  listRefs,
  readCommit,
  uncommittedDiff,
  uncommittedFiles,
} from "../../repo/history.ts";
import { repoConfigRefusal } from "../../repo/repo.ts";
import { branchOf, headOf, isRepoRoot, remoteUrl } from "../../repo/worktree.ts";
import { errorText } from "../../std/errors.ts";
import { resolveReal } from "../../std/files.ts";
import type { Json } from "../../std/values.ts";
import { type HttpRoute, type Req, type RouteHandler, sendJson } from "../http.ts";
import type { Project } from "../project.ts";
import type { AppContext } from "../projects.ts";

const BUSY_REFUSAL: string =
  "an agent is working in this folder, or a change in it waits for your answer: stop it or answer it first";
const DEFAULT_COMMITS: number = 300;
const MAX_COMMITS: number = 20_000;

type ProjectHandler = (request: Req, response: ServerResponse, project: Project) => Promise<void>;

function isText(value: unknown): boolean {
  return typeof value === "string";
}

const ACT_NEEDS: Record<GitAct["do"], (body: Json) => boolean> = {
  fetch: (): boolean => true,
  pull: (): boolean => true,
  push: (): boolean => true,
  switch: (body: Json): boolean => isText(body.ref),
  merge: (body: Json): boolean => isText(body.ref),
  delete: (body: Json): boolean => isText(body.ref),
  create: (body: Json): boolean =>
    isText(body.name) && isText(body.from) && typeof body.go === "boolean",
  pick: (body: Json): boolean => isText(body.id),
  revert: (body: Json): boolean => isText(body.id),
  commit: (body: Json): boolean =>
    isText(body.message) && Array.isArray(body.files) && body.files.every(isText),
};

function isActName(name: string): name is GitAct["do"] {
  return Object.hasOwn(ACT_NEEDS, name);
}

function isGitAct(body: Json): body is Json & GitAct {
  const name = String(body.do);
  return isActName(name) && ACT_NEEDS[name](body);
}

function taskChats(project: Project): Map<string, string> {
  const chats = new Map<string, string>();
  for (const { branch, chat } of project.copies?.branches() ?? []) chats.set(branch, chat);
  for (const feature of project.orch.features())
    if (feature.git?.branch)
      chats.set(feature.git.branch, project.links.chatOf(feature.id) ?? feature.id);
  return chats;
}

function refsShown(refs: readonly (GitRef & { folder: string })[], project: Project): GitRef[] {
  const tasks = taskChats(project);
  const ownFolder = resolveReal(project.repo);
  return refs.map(({ folder, ...ref }) => {
    const task = ref.kind === "branch" ? tasks.get(ref.name) : undefined;
    return {
      ...ref,
      ...(task === undefined ? {} : { channel: task }),
      ...(folder !== "" && resolveReal(folder) !== ownFolder ? { elsewhere: folder } : {}),
    };
  });
}

function commitLimit(asked: number): number {
  return Number.isInteger(asked) ? Math.min(Math.max(asked, 1), MAX_COMMITS) : DEFAULT_COMMITS;
}

async function view(request: Req, response: ServerResponse, project: Project): Promise<void> {
  const { repo } = project;
  if (!(await isRepoRoot(repo))) return sendJson(response, { git: null } satisfies GitBody);
  const refused: string | null = await repoConfigRefusal(repo);
  if (refused !== null) return sendJson(response, { error: refused }, 409);
  const ref = request.query.get("ref") || null;
  if (ref !== null && !isRef(ref)) return sendJson(response, { error: "no such branch" }, 400);
  const limit = commitLimit(Number(request.query.get("limit") ?? DEFAULT_COMMITS));
  const [branch, head, refs, left] = await Promise.all([
    branchOf(repo),
    headOf(repo),
    listRefs(repo),
    uncommittedFiles(repo),
  ]);
  const { commits, more } = await listCommits(repo, { ref, head: head !== null, limit });
  const body: GitBody = {
    git: {
      branch,
      head,
      refs: refsShown(refs, project),
      commits,
      more,
      left,
      remote: (await remoteUrl(repo)) !== null || refs.some((each) => each.kind === "remote"),
      busy: project.orch.conductor.inUse(repo),
    },
  };
  sendJson(response, body);
}

async function commitDetail(
  request: Req,
  response: ServerResponse,
  project: Project,
): Promise<void> {
  const body = await readCommit(project.repo, request.query.get("id") ?? "");
  if (body === null) return sendJson(response, { error: "There is no such commit here." }, 404);
  sendJson(response, body);
}

async function diff(request: Req, response: ServerResponse, project: Project): Promise<void> {
  const file = request.query.get("file") ?? "";
  const id = request.query.get("id") ?? "";
  const refused: string | null = await repoConfigRefusal(project.repo);
  if (refused !== null) return sendJson(response, { error: refused }, 409);
  const body =
    id === ""
      ? await uncommittedDiff(project.repo, file)
      : await commitDiff(project.repo, id, file);
  if (body === null) return sendJson(response, { error: `nothing changed in ${file} there` }, 404);
  sendJson(response, body);
}

function gitActHandler(git: AppContext["git"]): ProjectHandler {
  return async (request: Req, response: ServerResponse, project: Project): Promise<void> => {
    const act = await request.json();
    if (!isGitAct(act)) return sendJson(response, { error: "unknown git action" }, 400);
    if (!(await isRepoRoot(project.repo))) {
      const notOwn = "this folder is not a git repository of its own";
      return sendJson(response, { error: notOwn }, 409);
    }
    if (movesFiles(act) && project.orch.conductor.inUse(project.repo))
      return sendJson(response, { error: BUSY_REFUSAL }, 409);
    try {
      sendJson(response, { ok: true, note: await runGitAction(project.repo, act, git) });
    } catch (error) {
      if (error instanceof UnmergedBranchError)
        return sendJson(response, { ok: false, only: error.onlyHereCount });
      sendJson(response, { error: errorText(error) }, 409);
    }
  };
}

export function repoRoutes({ projects, git }: Pick<AppContext, "projects" | "git">): HttpRoute[] {
  const onDisk =
    (handler: ProjectHandler): RouteHandler =>
    async (request: Req, response: ServerResponse): Promise<void> => {
      const project = projects.forRequest(request);
      if (project.copies === null)
        return sendJson(response, { error: "The code is not on this server." }, 404);
      return handler(request, response, project);
    };

  return [
    [["GET"], /^\/api\/repo$/, onDisk(view)],
    [["GET"], /^\/api\/repo\/commit$/, onDisk(commitDetail)],
    [["GET"], /^\/api\/repo\/diff$/, onDisk(diff)],
    [["POST"], /^\/api\/repo$/, onDisk(gitActHandler(git))],
  ];
}
