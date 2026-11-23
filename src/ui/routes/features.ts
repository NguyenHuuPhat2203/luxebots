/** The features of the project on screen: their summaries, the human's answer to a gate, QA's screenshots. */
import type { ServerResponse } from "node:http";
import path from "node:path";
import { isFile, type Json, ValueError } from "../../compat.ts";
import { planFromDict, Role } from "../../domain.ts";
import { FLOWS_OFF } from "../../orchestrator/service.ts";
import { asGate, Gate, specFromDict, title, waitingGate } from "../../orchestrator/state.ts";
import type { FeatureSummary, TaskSummary } from "../../wire.ts";
import { BadRequest, field, type Req, type Route, sendFile, sendJson } from "../http.ts";
import type { Project } from "../project.ts";
import type { Server } from "../projects.ts";

/** The gate a decision names: a gate that does not exist is the sender's mistake (400). */
function gateField(body: Json): Gate {
  try {
    return asGate(body.gate);
  } catch (e) {
    if (e instanceof ValueError) throw new BadRequest(`invalid gate: ${e.message}`);
    throw e;
  }
}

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
          ? "review"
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
  };
}

export function featureRoutes(s: Pick<Server, "projects">): Route[] {
  const cur = (req: Req): Project => s.projects.current(req.user.name);

  async function features(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    // Old features are hidden while the flow is off: no gate dock, bell rows, DAG or office figures.
    sendJson(res, p.orch.flowsOn ? p.orch.featureIds().map((i) => summary(p, i)) : []);
  }

  /** Why an edited plan or spec cannot be taken (the text of the 400); null when it can. */
  function refusal(gate: Gate, out: Json): string | null {
    try {
      if (gate === Gate.PLAN) planFromDict(out);
      if (gate === Gate.SPEC) specFromDict(out);
    } catch (e) {
      if (!(e instanceof ValueError)) throw e;
      return gate === Gate.PLAN ? `invalid plan: ${e.message}` : e.message;
    }
    return null;
  }

  /** The web card's answer to the gate it shows. */
  async function decide(req: Req, res: ServerResponse): Promise<void> {
    const orch = cur(req).orch;
    const fid = req.params.id;
    const body = await req.json();
    const gate = gateField(body);
    const raw = body.output ?? null; // the plan or spec as the human edited it
    if (raw !== null && (typeof raw !== "object" || Array.isArray(raw))) {
      return sendJson(res, { error: "output must be an object" }, 400);
    }
    const out = raw as Json | null;
    const refused = out === null ? null : refusal(gate, out);
    if (refused !== null) return sendJson(res, { error: refused }, 400);
    const task = typeof body.task_id === "string" ? body.task_id : null;
    const note = await orch.decide(fid, Boolean(body.approved), {
      reason: field(body, "reason"),
      at: [gate, task],
      output: out,
    });
    if (note === FLOWS_OFF) return sendJson(res, { error: note }, 409);
    if (note === null) {
      return sendJson(res, { error: `feature ${fid} is not waiting at that gate` }, 409);
    }
    sendJson(res, { ok: true });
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
    [["POST"], /^\/api\/features\/(?<id>[^/]+)\/decide$/, decide],
    [["GET"], /^\/api\/features\/(?<id>[^/]+)\/shots\/(?<name>[^/]+)$/, shot],
  ];
}
