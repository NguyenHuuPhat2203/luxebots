/** What the Git pane reads of the project's repository, and what its human does with the branches. */
import type { ServerResponse } from "node:http";
import type { GitAct, GitBody } from "../../core/wire.ts";
import { movesFiles, OnlyHere, runGitAction } from "../../repo/branches.ts";
import {
  commitDiff,
  isRef,
  listCommits,
  listRefs,
  readCommit,
  uncommittedDiff,
  uncommittedFiles,
} from "../../repo/history.ts";
import { branchOf, headOf, isRepoRoot, remoteUrl } from "../../repo/worktree.ts";
import { errorText, resolveReal } from "../../std/compat.ts";
import { type HttpRoute, type Req, type RouteHandler, sendJson } from "../http.ts";
import type { Project } from "../project.ts";
import type { Server } from "../projects.ts";

const BUSY =
  "an agent is working in this folder, or a change in it waits for your answer: stop it or answer it first";
const LIMIT = 300;
const MOST = 20_000;

const isText = (v: unknown): boolean => typeof v === "string";
/** What each act needs beside its name. */
const NEEDS: Record<GitAct["do"], (b: Record<string, unknown>) => boolean> = {
  fetch: () => true,
  pull: () => true,
  push: () => true,
  switch: (b) => isText(b.ref),
  merge: (b) => isText(b.ref),
  delete: (b) => isText(b.ref),
  create: (b) => isText(b.name) && isText(b.from) && typeof b.go === "boolean",
  pick: (b) => isText(b.id),
  revert: (b) => isText(b.id),
  commit: (b) => isText(b.message) && Array.isArray(b.files) && b.files.every(isText),
};

/** The body of a POST as an act; null: it is none. */
function actOf(b: Record<string, unknown>): GitAct | null {
  const name = String(b.do);
  return Object.hasOwn(NEEDS, name) && NEEDS[name as GitAct["do"]](b) ? (b as GitAct) : null;
}

/** branch -> the channel whose agents work on it in a copy of their own. */
function tasksOf(p: Project): Map<string, string> {
  const at = new Map<string, string>();
  for (const { branch, chat } of p.copies?.branches() ?? []) at.set(branch, chat);
  for (const f of p.orch.features())
    if (f.git?.branch) at.set(f.git.branch, p.links.chat(f.id) ?? f.id);
  return at;
}

export function repoRoutes(s: Pick<Server, "projects" | "git">): HttpRoute[] {
  const here =
    (fn: (req: Req, res: ServerResponse, p: Project) => Promise<void>) =>
    async (...[req, res]: Parameters<RouteHandler>): Promise<void> => {
      const p = s.projects.of(req);
      // a company server's repo is on its user's machine
      if (p.copies === null)
        return sendJson(res, { error: "The code is not on this server." }, 404);
      return fn(req, res, p);
    };

  const view = here(async (req, res, p) => {
    const { repo } = p;
    // a folder inside somebody else's repository (the default workspace of a checkout) has none of its own
    if (!(await isRepoRoot(repo))) return sendJson(res, { git: null } satisfies GitBody);
    const ref = req.query.get("ref") || null;
    if (ref !== null && !isRef(ref)) return sendJson(res, { error: "no such branch" }, 400);
    const asked = Number(req.query.get("limit") ?? LIMIT);
    const limit = Number.isInteger(asked) ? Math.min(Math.max(asked, 1), MOST) : LIMIT;
    const [branch, head, all, open] = await Promise.all([
      branchOf(repo),
      headOf(repo),
      listRefs(repo),
      uncommittedFiles(repo),
    ]);
    const { commits, more } = await listCommits(repo, { ref, head: head !== null, limit });
    const tasks = tasksOf(p);
    const mine = resolveReal(repo);
    const body: GitBody = {
      git: {
        branch,
        head,
        refs: all.map(({ folder, ...r }) => {
          const task = r.kind === "branch" ? tasks.get(r.name) : undefined;
          return {
            ...r,
            ...(task === undefined ? {} : { task }),
            ...(folder !== "" && resolveReal(folder) !== mine ? { elsewhere: folder } : {}),
          };
        }),
        commits,
        more,
        left: open,
        remote: (await remoteUrl(repo)) !== null || all.some((r) => r.kind === "remote"),
        busy: p.orch.conductor.inUse(repo),
      },
    };
    sendJson(res, body);
  });

  const one = here(async (req, res, p) => {
    const body = await readCommit(p.repo, req.query.get("id") ?? "");
    if (body === null) return sendJson(res, { error: "There is no such commit here." }, 404);
    sendJson(res, body);
  });

  const diff = here(async (req, res, p) => {
    const file = req.query.get("file") ?? "";
    const id = req.query.get("id") ?? "";
    const body =
      id === "" ? await uncommittedDiff(p.repo, file) : await commitDiff(p.repo, id, file);
    if (body === null) return sendJson(res, { error: `nothing changed in ${file} there` }, 404);
    sendJson(res, body);
  });

  /** 409: it was not done, and why. `only`: neither: a delete that would lose that many commits asks to be sure. */
  const does = here(async (req, res, p) => {
    const a = actOf(await req.json());
    if (a === null) return sendJson(res, { error: "unknown git action" }, 400);
    if (!(await isRepoRoot(p.repo)))
      return sendJson(res, { error: "this folder is not a git repository of its own" }, 409);
    // ponytail: an agent that starts while git runs is not held back; a lock both take if that is ever seen
    if (movesFiles(a) && p.orch.conductor.inUse(p.repo)) return sendJson(res, { error: BUSY }, 409);
    try {
      sendJson(res, { ok: true, note: await runGitAction(p.repo, a, s.git) });
    } catch (e) {
      if (e instanceof OnlyHere) return sendJson(res, { ok: false, only: e.count });
      sendJson(res, { error: errorText(e) }, 409);
    }
  });

  return [
    [["GET"], /^\/api\/repo$/, view],
    [["GET"], /^\/api\/repo\/commit$/, one],
    [["GET"], /^\/api\/repo\/diff$/, diff],
    [["POST"], /^\/api\/repo$/, does],
  ];
}
