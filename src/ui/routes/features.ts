/** The features of the project on screen: their summaries and QA's screenshots (a gate is answered as any slip: `routes/slips.ts`). */
import type { ServerResponse } from "node:http";
import path from "node:path";
import { Role } from "../../core/domain.ts";
import type { FeatureSummary, TaskSummary } from "../../core/wire.ts";
import { title, waitingGate } from "../../orchestrator/state.ts";
import { isFile } from "../../std/compat.ts";
import { type Req, type Route, sendFile, sendJson } from "../http.ts";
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
      depends_on: [...t.depends_on],
      status: f.done_tasks.has(t.id)
        ? "done"
        : f.changes.has(t.id)
          ? "gate"
          : f.dispatched.has(t.id)
            ? "running"
            : "pending",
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
    waiting: w ? { gate: String(w[0]), task_id: w[1] } : null,
    chat: p.links.chat(fid),
    cost_usd: f.cost_usd,
    fix_round: f.fix_round,
    model: f.model,
    effort: f.effort,
    tasks,
    // Claude Code session per role (.luxebots/claude/projects/<cwd>/<id>.jsonl): the raw
    // conversation memory; resumed on every turn, basis for history/memory features.
    sessions,
    branch: f.git?.branch ?? null,
    pr: f.pr,
  };
}

export function featureRoutes(s: Pick<Server, "projects">): Route[] {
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

  return [
    [["GET"], /^\/api\/features$/, features],
    [["GET"], /^\/api\/features\/(?<id>[^/]+)\/shots\/(?<name>[^/]+)$/, shot],
  ];
}
