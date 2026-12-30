import type { ServerResponse } from "node:http";
import type {
  AccountStatus,
  AreaReply,
  Connections,
  GitStatus,
  InboxStatus,
  McpStatus,
  RoutineStatus,
  ScorecardBody,
  SecretsStatus,
  SettingsStatus,
} from "../../core/wire.ts";
import { scorecardOf } from "../../reports/stats.ts";
import { settingsStatus } from "../commands/setup.ts";
import { ADMIN_COMMANDS, appRows, COMMANDS } from "../commands/table.ts";
import {
  adminOnly,
  field,
  type HttpRoute,
  type Req,
  type RouteHandler,
  sendJson,
} from "../http.ts";
import type { Project } from "../project.ts";
import type { AppContext } from "../projects.ts";

interface AreaSpec<Status> {
  readonly commands: readonly string[];
  status(project: Project): Status | Promise<Status>;
  isAvailable?(project: Project): boolean;
  accepts?(command: string): boolean;
}

const NOT_HERE: string = "not available in this app";

function hasArguments(command: string): boolean {
  return command.split(/\s+/).length > 1;
}

function isAvailable<Status>(spec: AreaSpec<Status>, project: Project): boolean {
  return spec.isAvailable?.(project) ?? true;
}

function isCommandOfArea<Status>(spec: AreaSpec<Status>, command: string): boolean {
  const [first] = command.split(/\s+/);
  return spec.commands.includes(first) && (spec.accepts?.(command) ?? true);
}

async function runAreaCommand<Status>(
  { projects, nothing }: AppContext,
  spec: AreaSpec<Status>,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  if (!isAvailable(spec, projects.forRequest(request)))
    return sendJson(response, { error: NOT_HERE }, 404);
  const command = field(await request.json(), "command").trim();
  if (!isCommandOfArea(spec, command)) {
    const [first] = command.split(/\s+/);
    return sendJson(response, { error: `not a command of this area: ${first}` }, 400);
  }
  const project = projects.forRequest(request);
  const said: string[] = [];
  const ok = await project.commands.run(command, {
    chat: "",
    kit: nothing,
    admin: request.user.admin,
    via: "web",
    say: async (text: string): Promise<void> => void said.push(text),
  });
  const body: AreaReply<Status> = {
    reply: said.join("\n"),
    ok,
    status: await spec.status(project),
  };
  sendJson(response, body);
}

function areaRoutes<Status>(server: AppContext, name: string, spec: AreaSpec<Status>): HttpRoute[] {
  const isForAdmin = spec.commands.some((command) => ADMIN_COMMANDS.includes(command));
  const guard = (handler: RouteHandler): RouteHandler =>
    isForAdmin ? adminOnly(handler) : handler;
  const get = guard(async (request: Req, response: ServerResponse): Promise<void> => {
    const project = server.projects.forRequest(request);
    if (!isAvailable(spec, project)) return sendJson(response, { error: NOT_HERE }, 404);
    sendJson(response, await spec.status(project));
  });
  const post = guard(
    (request: Req, response: ServerResponse): Promise<void> =>
      runAreaCommand(server, spec, request, response),
  );
  const pattern = new RegExp(`^\\/api\\/${name}$`);
  return [
    [["GET"], pattern, get],
    [["POST"], pattern, post],
  ];
}

async function accountStatus({ auth, meter, luxebots }: AppContext): Promise<AccountStatus> {
  const account = await auth.status();
  const loggedIn = Boolean(account.loggedIn);
  const signedInMethod = loggedIn ? "subscription" : "none";
  return {
    loggedIn,
    method: auth.usingApiKey() ? "api key" : signedInMethod,
    email: loggedIn && typeof account.email === "string" ? account.email : "",
    rateLimit: meter.quota(),
    claudeCode: await auth.cli.view(),
    luxebots: luxebots(),
  };
}

async function secretsStatus({ secrets, auth }: AppContext): Promise<SecretsStatus> {
  return {
    secrets: secrets.list(),
    subscription: !auth.usingApiKey() && (await auth.loggedIn()),
  };
}

function machineAreas(server: AppContext): HttpRoute[] {
  const { projects, inbox, git, mcp, meter } = server;
  return [
    ...areaRoutes(server, "account", {
      commands: ["/login", "/logout", "/update"],
      status: (): Promise<AccountStatus> => accountStatus(server),
    }),
    ...areaRoutes(server, "settings", {
      commands: ["/settings"],
      status: (project: Project): SettingsStatus => settingsStatus(project.settings, meter.spent()),
    }),
    ...areaRoutes(server, "inbox", {
      commands: ["/inbox"],
      isAvailable: (): boolean => inbox !== null,
      accepts: hasArguments,
      status: (): InboxStatus | undefined => inbox?.status(),
    }),
    ...areaRoutes(server, "git", {
      commands: ["/git"],
      isAvailable: (): boolean => git !== null,
      status: async (project: Project): Promise<GitStatus | null> =>
        git?.status({
          remoteUrl: await project.orch.shipping.remoteUrl(),
          botOn: project.orch.bot.isOn(),
        }) ?? null,
    }),
    ...areaRoutes(server, "mcp", {
      commands: ["/mcp"],
      isAvailable: (): boolean => mcp !== null,
      accepts: hasArguments,
      status: (): McpStatus | undefined => mcp?.status(),
    }),
    ...areaRoutes(server, "secrets", {
      commands: ["/secret"],
      isAvailable: (): boolean => !projects.remote,
      status: (): Promise<SecretsStatus> => secretsStatus(server),
    }),
  ];
}

function projectAreas(server: AppContext): HttpRoute[] {
  return [
    ...areaRoutes(server, "routines", {
      commands: ["/routine"],
      isAvailable: (project: Project): boolean => project.routines !== null,
      status: (project: Project): RoutineStatus[] | undefined => project.routines?.status(),
    }),
    ...areaRoutes(server, "scorecard", {
      commands: ["/retro"],
      accepts: (command: string): boolean => command === "/retro",
      status: (project: Project): ScorecardBody => ({
        stats: scorecardOf(project.orch, project.changes),
        retro: project.retro.status(),
      }),
    }),
  ];
}

function connectionRoutes({ inbox, git, apps }: AppContext): HttpRoute[] {
  const connections = adminOnly(async (_request: Req, response: ServerResponse): Promise<void> => {
    if (inbox === null && git === null && apps.size === 0) {
      return sendJson(response, { error: "no connections here" }, 404);
    }
    const body: Connections = Object.fromEntries(
      [...apps].map(([name, app]) => [name, app.status()]),
    );
    sendJson(response, body);
  });

  const connect = adminOnly(async (request: Req, response: ServerResponse): Promise<void> => {
    const app = apps.get(request.params.app);
    if (app === undefined) return sendJson(response, { error: "no such app" }, 404);
    const body = await request.json();
    if (typeof body.command !== "string") {
      return sendJson(response, { error: "command must be a string" }, 400);
    }
    const reply = await app.command(body.command);
    sendJson(response, { reply, status: app.status() });
  });

  return [
    [["GET"], /^\/api\/connections$/, connections],
    [["POST"], /^\/api\/connections\/(?<app>[^/]+)$/, connect],
  ];
}

export function settingsRoutes(server: AppContext): HttpRoute[] {
  return [
    [
      ["GET"],
      /^\/api\/commands$/,
      async (_request: Req, response: ServerResponse): Promise<void> =>
        sendJson(response, [...COMMANDS, ...appRows(server.apps)]),
    ],
    ...machineAreas(server),
    ...projectAreas(server),
    ...connectionRoutes(server),
  ];
}
