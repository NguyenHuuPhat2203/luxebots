import type { ServerResponse } from "node:http";
import path from "node:path";
import { DEFAULT_TASK_MODEL, Role } from "../../core/domain.ts";
import type { FeatureSummary, TaskSummary } from "../../core/wire.ts";
import { GitHostError } from "../../integrations/git_contract.ts";
import { featureTitle } from "../../orchestrator/slips.ts";
import { type Feature, taskStatus, waitingGate } from "../../orchestrator/state.ts";
import { WorktreeError } from "../../repo/worktree.ts";
import { errorText, InvalidValueError } from "../../std/errors.ts";
import { isFile } from "../../std/files.ts";
import { field, type HttpRoute, type Req, type RouteHandler, sendFile, sendJson } from "../http.ts";
import type { Project } from "../project.ts";
import type { AppContext } from "../projects.ts";

interface FeatureActRequest {
  readonly project: Project;
  readonly featureId: string;
  readonly reason: string;
  readonly isUrgent: boolean;
}

type FeatureAct = (request: FeatureActRequest) => Promise<void>;

const FEATURE_ACTS: Readonly<Record<string, FeatureAct>> = {
  retry: ({ project, featureId, reason }: FeatureActRequest): Promise<void> =>
    project.orch.retry(featureId, reason),
  fix: ({ project, featureId, reason }: FeatureActRequest): Promise<void> =>
    project.orch.fix(featureId, reason),
  cancel: ({ project, featureId, reason }: FeatureActRequest): Promise<void> =>
    project.orch.cancel(featureId, reason),
  urgent: ({ project, featureId, isUrgent }: FeatureActRequest): Promise<void> =>
    project.orch.urgent(featureId, isUrgent),
};

const ERRORS_TOLD_TO_THE_HUMAN = [InvalidValueError, WorktreeError, GitHostError] as const;

function taskSummaries(feature: Feature): TaskSummary[] {
  return (feature.plan?.tasks ?? []).map(
    (task): TaskSummary => ({
      id: task.id,
      role: String(task.role),
      dependsOn: [...task.dependsOn],
      status: taskStatus(feature, task.id),
      instruction: task.instruction,
      files: [...task.files],
      model: task.model ?? DEFAULT_TASK_MODEL,
    }),
  );
}

type SessionOf = ReturnType<Project["orch"]["sessionSnapshot"]>;

function sessionsOf(sessionOf: SessionOf, featureId: string): Record<string, string> {
  const sessions: Record<string, string> = {};
  for (const role of Object.values(Role)) {
    const session = sessionOf(featureId, role);
    if (session) sessions[String(role)] = session;
  }
  return sessions;
}

function summary(project: Project, featureId: string, sessionOf: SessionOf): FeatureSummary {
  const feature = project.orch.feature(featureId);
  const waiting = waitingGate(feature);
  return {
    id: featureId,
    title: featureTitle(feature),
    state: String(feature.state),
    stopReason: feature.stopReason,
    waiting: waiting ? { gate: String(waiting.gate), taskId: waiting.taskId } : null,
    chat: project.links.chatOf(featureId),
    costUsd: feature.costUsd,
    fixRound: feature.fixRound,
    model: feature.model,
    effort: feature.effort,
    urgent: feature.urgent,
    tasks: taskSummaries(feature),
    sessions: sessionsOf(sessionOf, featureId),
    branch: feature.git?.branch ?? null,
    mergeRequest: feature.mergeRequest,
    squad: feature.squad,
    objections: feature.findings.length,
  };
}

function isToldToTheHuman(error: unknown): boolean {
  return ERRORS_TOLD_TO_THE_HUMAN.some((kind) => error instanceof kind);
}

export function featureRoutes({ projects }: Pick<AppContext, "projects">): HttpRoute[] {
  async function features(request: Req, response: ServerResponse): Promise<void> {
    const project = projects.forRequest(request);
    const { orch } = project;
    const sessionOf = orch.sessionSnapshot();
    const summaries = orch.flowsOn
      ? orch.featureIds().map((featureId) => summary(project, featureId, sessionOf))
      : [];
    sendJson(response, summaries);
  }

  async function screenshot(request: Req, response: ServerResponse): Promise<void> {
    const folder = projects.forRequest(request).orch.shots;
    const { id: featureId, name } = request.params;
    const isName = /^[0-9a-f]+$/.test(featureId) && /^[a-z0-9-]+\.png$/.test(name);
    if (!folder || !isName || !isFile(path.join(folder, featureId, name))) {
      return sendJson(response, { error: "no such screenshot" }, 404);
    }
    sendFile(response, path.join(folder, featureId, name));
  }

  const actRoute =
    (run: FeatureAct): RouteHandler =>
    async (request: Req, response: ServerResponse): Promise<void> => {
      const body = await request.json();
      const reason = field(body, "reason").trim();
      const project = projects.forRequest(request);
      try {
        await run({ project, featureId: request.params.id, reason, isUrgent: body.on === true });
      } catch (error) {
        if (!isToldToTheHuman(error)) throw error;
        return sendJson(response, { error: errorText(error) }, 409);
      }
      sendJson(response, { ok: true });
    };

  return [
    [["GET"], /^\/api\/features$/, features],
    ...Object.entries(FEATURE_ACTS).map(
      ([name, run]): HttpRoute => [
        ["POST"],
        new RegExp(`^\\/api\\/features\\/(?<id>[^/]+)\\/${name}$`),
        actRoute(run),
      ],
    ),
    [["GET"], /^\/api\/features\/(?<id>[^/]+)\/shots\/(?<name>[^/]+)$/, screenshot],
  ];
}
