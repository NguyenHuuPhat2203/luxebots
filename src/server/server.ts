import type { RequestListener, ServerResponse } from "node:http";
import type { Users } from "../core/users.ts";
import { isAbort, sleep } from "../std/aio.ts";
import { errorText } from "../std/errors.ts";
import type { EditorEndpoint } from "./editor/endpoint.ts";
import { authed, type HttpRoute, OwnHostOnly, type Req, router, SameOrigin } from "./http.ts";
import type { AppContext } from "./projects.ts";
import { canvasRoutes } from "./routes/canvas.ts";
import { challengeRoutes } from "./routes/challenge.ts";
import { changeRoutes } from "./routes/changes.ts";
import { chatRoutes } from "./routes/chat.ts";
import { codeRoutes } from "./routes/code.ts";
import { exportRoutes } from "./routes/export.ts";
import { featureRoutes } from "./routes/features.ts";
import { machineRoutes } from "./routes/machine.ts";
import { memoryRoutes } from "./routes/memory.ts";
import { metricRoutes } from "./routes/metrics.ts";
import { repoRoutes } from "./routes/repo.ts";
import { sessionRoutes } from "./routes/session.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { slipRoutes } from "./routes/slips.ts";
import { staticRoutes } from "./routes/static.ts";

const CLOCK_PERIOD_S: number = 5;

export interface App {
  readonly handler: RequestListener;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface AppOptions {
  readonly users?: Users;
  readonly period?: number;
  readonly light?: boolean;
}

function secretsRefresher(secrets: AppContext["secrets"]): () => void {
  let lastProblem: string = "";
  return (): void => {
    try {
      secrets.refresh();
      lastProblem = "";
    } catch (error) {
      const problem: string = errorText(error);
      if (problem !== lastProblem) console.error(`luxebots: ${problem}`);
      lastProblem = problem;
    }
  };
}

type Job = () => Promise<unknown>;

function dueJobs(context: AppContext, signal: AbortSignal): Job[] {
  const inbox: AppContext["inbox"] = context.inbox;
  const jobs: Job[] = inbox ? [(): Promise<unknown> => inbox.round()] : [];
  for (const project of context.projects.builtProjects()) {
    const routines = project.routines;
    if (routines) jobs.push((): Promise<unknown> => routines.tick());
    if (context.git) jobs.push((): Promise<unknown> => project.orch.pollPRs({ signal }));
  }
  return jobs;
}

async function runClock(
  context: AppContext,
  periodSeconds: number,
  signal: AbortSignal,
): Promise<void> {
  const refreshSecrets: () => void = secretsRefresher(context.secrets);
  try {
    while (!signal.aborted) {
      refreshSecrets();
      await Promise.allSettled(dueJobs(context, signal).map(async (job: Job) => job()));
      await sleep(periodSeconds * 1000, signal);
    }
  } catch (error) {
    if (!isAbort(error)) throw error;
  }
}

function routesOf(context: AppContext, editor: EditorEndpoint, users: Users | null): HttpRoute[] {
  return [
    ...staticRoutes(),
    ...sessionRoutes(users),
    ...authed(users, [
      ...featureRoutes(context),
      ...slipRoutes(context),
      ...exportRoutes(context),
      ...challengeRoutes(context),
      ...chatRoutes(context),
      ...changeRoutes(context),
      ...canvasRoutes(context),
      ...codeRoutes(context),
      ...repoRoutes(context),
      ...machineRoutes(context),
      ...settingsRoutes(context),
      ...memoryRoutes(context),
      ...metricRoutes(context),
      [
        ["POST"],
        /^\/v1\/chat\/completions$/,
        (request: Req, response: ServerResponse): Promise<void> =>
          editor.completions(request, response),
      ],
    ]),
  ];
}

export function createApp(
  context: AppContext,
  editor: EditorEndpoint,
  options: AppOptions = {},
): App {
  const { users = null, period = CLOCK_PERIOD_S, light = false } = options;
  const lifespan: AbortController = new AbortController();
  let tasks: Promise<unknown>[] = [];

  async function start(): Promise<void> {
    if (light) return;
    await context.projects.openKnown();
    tasks = [runClock(context, period, lifespan.signal)];
    for (const bridge of context.apps.values()) tasks.push(bridge.run(lifespan.signal));
    for (const task of tasks) task.catch((error: unknown) => console.error(error));
  }

  async function stop(): Promise<void> {
    lifespan.abort();
    await Promise.allSettled([...tasks, context.projects.stop()]);
    await context.projects.stop();
  }

  const handler = SameOrigin(router(routesOf(context, editor, users)));
  return { handler: users === null ? OwnHostOnly(handler) : handler, start, stop };
}
