/** The features of the project on screen: their summaries, QA's screenshots, and retrying, fixing or cancelling one (a gate is answered as any slip: `routes/slips.ts`). */
import type { ServerResponse } from "node:http";
import path from "node:path";
import { Role } from "../../core/domain.ts";
import type { FeatureSummary, TaskSummary } from "../../core/wire.ts";
import { GitHostError } from "../../integrations/git_host.ts";
import { taskStatus, title, waitingGate } from "../../orchestrator/state.ts";
import { WorktreeError } from "../../repo/worktree.ts";
import { errorText, InvalidValueError, isFile } from "../../std/compat.ts";
import { field, type HttpRoute, type Req, type RouteHandler, sendFile, sendJson } from "../http.ts";
import type { Project } from "../project.ts";
import type { Server } from "../projects.ts";

function summary(p: Project, fid: string): FeatureSummary {
  const orch = p.orch;
  const f = orch.feature(fid);
  const w = waitingGate(f);
  const tasks = (f.plan ? f.plan.tasks : []).map(
    (t): TaskSummary => ({
      id: t.id,
      role: String(t.role),
      dependsOn: [...t.dependsOn],
      status: taskStatus(f, t.id),
    }),
  );
  const sessions: Record<string, string> = {};
  for (const r of Object.values(Role)) {
    const s = orch.session(fid, r);
    if (s) sessions[String(r)] = s;
  }
  return {
    id: fid,
    title: title(f),
    state: String(f.state),
    halted: f.halted,
    waiting: w ? { gate: String(w[0]), taskId: w[1] } : null,
    chat: p.links.chat(fid),
    costUsd: f.costUsd,
    fixRound: f.fixRound,
    model: f.model,
    effort: f.effort,
    urgent: f.urgent,
    tasks,
    // Claude Code session per role (.luxebots/claude/projects/<cwd>/<id>.jsonl): the raw
    // conversation memory; resumed on every turn, basis for history/memory features.
    sessions,
    branch: f.git?.branch ?? null,
    pr: f.pr,
  };
}

export function featureRoutes(s: Pick<Server, "projects">): HttpRoute[] {
  const cur = (req: Req): Project => s.projects.of(req);

  async function features(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    // Old features are hidden while the flow is off: no gate dock, bell rows, DAG or office figures.
    sendJson(res, p.orch.flowsOn ? p.orch.featureIds().map((i) => summary(p, i)) : []);
  }

  /** A screenshot QA took of the running app (the done gate shows them). */
  async function shot(req: Req, res: ServerResponse): Promise<void> {
    const shots = cur(req).orch.shots;
    const { id: fid, name } = req.params;
    const ok = shots && /^[0-9a-f]+$/.test(fid) && /^[a-z0-9-]+\.png$/.test(name);
    if (!ok || !isFile(path.join(shots, fid, name))) {
      return sendJson(res, { error: "no such screenshot" }, 404);
    }
    sendFile(res, path.join(shots, fid, name));
  }

  /** `POST /api/features/<id>/retry`, `/fix` and `/cancel` `{reason}`, `/urgent` `{on}`: 409 with why when the feature cannot. */
  const act =
    (what: (p: Project, fid: string, reason: string, on: boolean) => Promise<void>): RouteHandler =>
    async (req, res) => {
      const body = await req.json();
      const reason = field(body, "reason").trim();
      try {
        await what(cur(req), req.params.id, reason, body.on === true);
      } catch (e) {
        // the git host or git itself said no: the human reads why, as with a command
        const told = [InvalidValueError, WorktreeError, GitHostError].some((k) => e instanceof k);
        if (!told) throw e;
        return sendJson(res, { error: errorText(e) }, 409);
      }
      sendJson(res, { ok: true });
    };

  return [
    [["GET"], /^\/api\/features$/, features],
    [
      ["POST"],
      /^\/api\/features\/(?<id>[^/]+)\/retry$/,
      act((p, fid, reason) => p.orch.retry(fid, reason)),
    ],
    [
      ["POST"],
      /^\/api\/features\/(?<id>[^/]+)\/fix$/,
      act((p, fid, reason) => p.orch.fix(fid, reason)),
    ],
    [
      ["POST"],
      /^\/api\/features\/(?<id>[^/]+)\/cancel$/,
      act((p, fid, reason) => p.orch.cancel(fid, reason)),
    ],
    [
      ["POST"],
      /^\/api\/features\/(?<id>[^/]+)\/urgent$/,
      act((p, fid, _reason, on) => p.orch.urgent(fid, on)),
    ],
    [["GET"], /^\/api\/features\/(?<id>[^/]+)\/shots\/(?<name>[^/]+)$/, shot],
  ];
}
