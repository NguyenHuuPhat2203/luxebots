/**
 * The Settings areas (account, model settings, inbox, routines, scorecard), the chat apps'
 * connections, and the command palette: each area's POST runs one line through `Commands`.
 */
import type { ServerResponse } from "node:http";
import type {
  AccountStatus,
  AreaReply,
  Connections,
  ScorecardBody,
  SecretsStatus,
} from "../../core/wire.ts";
import { card } from "../../reports/stats.ts";
import { settingsStatus } from "../commands/setup.ts";
import { ADMIN, appRows, COMMANDS } from "../commands/table.ts";
import {
  adminOnly,
  field,
  type HttpRoute,
  type Req,
  type RouteHandler,
  sendJson,
} from "../http.ts";
import type { Project } from "../project.ts";
import type { Server } from "../projects.ts";

export function settingsRoutes(s: Server): HttpRoute[] {
  const { projects, auth, inbox, git, mcp, secrets, apps, nothing, meter, luxebots } = s;
  const cur = (req: Req): Project => projects.of(req);

  /**
   * One Settings area: GET its structured status; POST `{command}` runs that one line
   * through `Commands` (same code as the chat box) and answers `{reply, ok, status}` (`ok`: the
   * command ran to its end, not refused or failed). The
   * reply is collected, not posted to a chat. `commands` are the first words it accepts;
   * `here` false = 404 (not on a company server); it is for the admin alone when one of
   * its commands is in `ADMIN` (403 for others).
   */
  function area(
    name: string,
    spec: {
      commands: string[];
      status(p: Project): unknown | Promise<unknown>;
      here?(p: Project): boolean;
      accepts?(command: string): boolean;
    },
  ): HttpRoute[] {
    const admin = spec.commands.some((c) => ADMIN.includes(c)); // as `Commands` itself decides
    const refused = (req: Req, res: ServerResponse): boolean => {
      if (spec.here && !spec.here(cur(req))) {
        sendJson(res, { error: "not available in this app" }, 404);
        return true;
      }
      return false;
    };
    const guard = admin ? adminOnly : (handler: RouteHandler) => handler;
    const get: RouteHandler = guard(async (req, res) => {
      if (refused(req, res)) return;
      sendJson(res, await spec.status(cur(req)));
    });
    const post: RouteHandler = guard(async (req, res) => {
      if (refused(req, res)) return;
      const command = field(await req.json(), "command").trim();
      const first = command.split(/\s+/)[0];
      if (!spec.commands.includes(first) || (spec.accepts && !spec.accepts(command))) {
        return sendJson(res, { error: `not a command of this area: ${first}` }, 400);
      }
      const p = cur(req);
      const said: string[] = [];
      const collect = async (t: string) => void said.push(t);
      const ok = await p.commands.run(command, {
        chat: "",
        kit: nothing,
        admin: req.user.admin,
        via: "web",
        say: collect,
      });
      const body: AreaReply = { reply: said.join("\n"), ok, status: await spec.status(p) };
      sendJson(res, body);
    });
    const pattern = new RegExp(`^\\/api\\/${name}$`);
    return [
      [["GET"], pattern, get],
      [["POST"], pattern, post],
    ];
  }

  const connections = adminOnly(async (_req, res) => {
    if (inbox === null && git === null && apps.size === 0) {
      return sendJson(res, { error: "no connections here" }, 404);
    }
    const body: Connections = Object.fromEntries(
      [...apps].map(([name, app]) => [name, app.status()]),
    );
    sendJson(res, body);
  });

  /** One chat app (admin only on a company server), by the name `/api/connections/<app>` uses. */
  const connect = adminOnly(async (req, res) => {
    const app = apps.get(req.params.app);
    if (app === undefined) return sendJson(res, { error: "no such app" }, 404);
    const body = await req.json();
    if (typeof body.command !== "string") {
      return sendJson(res, { error: "command must be a string" }, 400);
    }
    const reply = await app.command(body.command);
    sendJson(res, { reply, status: app.status() });
  });

  return [
    [
      ["GET"],
      /^\/api\/commands$/,
      async (_, res) => sendJson(res, [...COMMANDS, ...appRows(apps)]),
    ],
    ...area("account", {
      commands: ["/login", "/logout", "/update"],
      status: async (): Promise<AccountStatus> => {
        const st = await auth.status();
        const loggedIn = Boolean(st.loggedIn);
        return {
          loggedIn,
          method: auth.usingApiKey() ? "api key" : loggedIn ? "subscription" : "none",
          email: loggedIn && typeof st.email === "string" ? st.email : "",
          rateLimit: meter.quota(),
          claudeCode: await auth.cli.view(),
          luxebots: luxebots(),
        };
      },
    }),
    ...area("settings", {
      commands: ["/settings"],
      status: (p) => settingsStatus(p.settings, meter.spent()),
    }),
    ...area("inbox", {
      commands: ["/inbox"],
      here: () => inbox !== null,
      accepts: (c) => c.split(/\s+/).length > 1, // a bare /inbox is a fetch, not a setting
      status: () => inbox?.status(),
    }),
    ...area("git", {
      commands: ["/git"],
      here: () => git !== null,
      status: async (p) => git?.status(await p.orch.shipping.remoteUrl(), p.orch.bot.on()) ?? null,
    }),
    ...area("mcp", {
      commands: ["/mcp"],
      here: () => mcp !== null,
      accepts: (c) => c.split(/\s+/).length > 1, // a bare /mcp is the list: GET gives it
      status: () => mcp?.status(),
    }),
    ...area("secrets", {
      commands: ["/secret"],
      here: () => !projects.remote,
      status: async (): Promise<SecretsStatus> => ({
        secrets: secrets.list(),
        subscription: !auth.usingApiKey() && (await auth.loggedIn()),
      }),
    }),
    ...area("routines", {
      commands: ["/routine"],
      here: (p) => p.routines !== null,
      status: (p) => p.routines?.status(),
    }),
    ...area("scorecard", {
      commands: ["/retro"],
      accepts: (c) => c === "/retro", // only the report; `/retro apply` starts a developer turn
      status: (p): ScorecardBody => ({ stats: card(p.orch, p.changes), retro: p.retro.status() }),
    }),
    [["GET"], /^\/api\/connections$/, connections],
    [["POST"], /^\/api\/connections\/(?<app>[^/]+)$/, connect],
  ];
}
