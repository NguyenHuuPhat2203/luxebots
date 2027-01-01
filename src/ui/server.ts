/** The HTTP server: the routes of the web UI and the editor endpoint, and what runs unasked (the lifespan). */
import type { RequestListener } from "node:http";
import type { Users } from "../core/users.ts";
import { isAbort, sleep } from "../std/aio.ts";
import { errorText } from "../std/compat.ts";
import type { EditorEndpoint } from "./editor/chat.ts";
import { authed, RemoteGate, type RemotePolicy, type Route, router, SameOrigin } from "./http.ts";
import type { Server } from "./projects.ts";
import { canvasRoutes } from "./routes/canvas.ts";
import { changeRoutes } from "./routes/changes.ts";
import { chatRoutes } from "./routes/chat.ts";
import { codeRoutes } from "./routes/code.ts";
import { exportRoutes } from "./routes/export.ts";
import { featureRoutes } from "./routes/features.ts";
import { memoryRoutes } from "./routes/memory.ts";
import { mobileRoutes } from "./routes/mobile.ts";
import { repoRoutes } from "./routes/repo.ts";
import { sessionRoutes } from "./routes/session.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { slipRoutes } from "./routes/slips.ts";
import { staticRoutes } from "./routes/static.ts";

const CLOCK = 5; // seconds between two looks at what is due (the inbox's fetch, the routines)

export interface App {
  readonly handler: RequestListener;
  /** What runs unasked, as long as the server does (the lifespan). */
  start(): Promise<void>;
  /** Ends the lifespan and aborts the turns and runs that requests started, waiting for all of them. */
  stop(): Promise<void>;
}

/**
 * What an app is told besides its routes. `users` = a company server: every request carries a
 * personal key (none: a personal install, where every request is the owner's). `period` =
 * seconds between two rounds of the clock. `light`: nothing runs unasked (no picking up of
 * cut-off work, no clock, no chat apps): the app of a terminal chat, which only answers requests.
 */
export interface AppOptions {
  readonly users?: Users;
  readonly period?: number;
  readonly light?: boolean;
  /** Personal install: live remote-access policy (default: off, strict OwnHostOnly + SameOrigin). */
  readonly remote?: RemotePolicy;
}

/** `s` = the registry of projects and what they share (`compose` builds it). `editor` = the endpoint VS Code talks to. */
export function createApp(s: Server, editor: EditorEndpoint, opts: AppOptions = {}): App {
  const { users = null, period = CLOCK, light = false, remote } = opts;
  const lifespan = new AbortController();
  let tasks: Promise<unknown>[] = [];

  /**
   * What runs unasked, as long as the server does. At the start: the work of every
   * known project that the last run was stopped in the middle of. Then one clock for
   * the inbox's fetch and the routines of every project, and the chat apps.
   */
  async function start(): Promise<void> {
    if (light) return;
    await s.projects.openKnown();

    async function clock(signal: AbortSignal): Promise<void> {
      let unreadable = ""; // the secrets file's last problem, said once
      try {
        while (!signal.aborted) {
          // a key or token changed by `luxebots secret` reaches every consumer here, git on or off
          try {
            s.secrets.refresh();
            unreadable = "";
          } catch (e) {
            const why = errorText(e);
            if (why !== unreadable) console.error(`luxebots: ${why}`);
            unreadable = why;
          }
          const inbox = s.inbox;
          const jobs: (() => Promise<void>)[] = inbox ? [() => inbox.round()] : [];
          for (const p of s.projects.all()) {
            const r = p.routines;
            if (r) jobs.push(() => r.tick());
            if (s.git) jobs.push(async () => void (await p.orch.pollPRs({ signal })));
          }
          // ponytail: a round waits for its slowest job; a task per job if one stalls
          await Promise.allSettled(jobs.map(async (job) => job()));
          await sleep(period * 1000, signal);
        }
      } catch (e) {
        if (!isAbort(e)) throw e;
      }
    }

    tasks = [clock(lifespan.signal)];
    for (const app of s.apps.values()) tasks.push(app.run(lifespan.signal));
    // a bot or the clock that dies of a strange error leaves its line in the log
    for (const t of tasks) t.catch((e) => console.error(e));
  }

  async function stop(): Promise<void> {
    lifespan.abort();
    s.mobile?.closeAllStreams();
    // the runs are aborted while the clock ends; a round of it may start one more as it ends
    await Promise.allSettled([...tasks, s.projects.stop()]);
    await s.projects.stop();
    s.mobile?.flushReplayFloors();
  }

  const off: RemotePolicy = () => ({ on: false, origins: [] });
  const remotePolicy = remote ?? off;
  const apiRoutes: Route[] = [
    ...featureRoutes(s),
    ...slipRoutes(s),
    ...exportRoutes(s),
    ...chatRoutes(s),
    ...changeRoutes(s),
    ...canvasRoutes(s),
    ...codeRoutes(s),
    ...repoRoutes(s),
    ...settingsRoutes(s),
    ...memoryRoutes(s),
  ];
  const routes: Route[] = [
    ...staticRoutes(),
    ...sessionRoutes(users),
    ...authed(users, [
      ...apiRoutes,
      ...(users === null ? mobileRoutes(s, apiRoutes, remotePolicy) : []),
      [["POST"], /^\/v1\/chat\/completions$/, (req, res) => editor.completions(req, res)],
    ]),
  ];
  const inner = router(routes);
  return {
    handler: users === null ? RemoteGate(remotePolicy, inner) : SameOrigin(inner),
    start,
    stop,
  };
}
