/**
 * The Settings areas (account, model settings, inbox, routines, scorecard), the chat apps'
 * connections, and the command palette: each area's POST runs one line through `Commands`.
 */
import type { ServerResponse } from "node:http";
import type { AccountStatus, Connections, ScorecardBody, SecretsStatus } from "../../core/wire.ts";
import { card } from "../../reports/stats.ts";
import { settingsStatus } from "../commands/setup.ts";
import { ADMIN, appRows, COMMANDS } from "../commands/table.ts";
import { field, type Req, type Route, type RouteHandler, sendJson } from "../http.ts";
import type { Project } from "../project.ts";
import type { Server } from "../projects.ts";

export function settingsRoutes(
  s: Pick<Server, "projects" | "auth" | "inbox" | "git" | "mcp" | "secrets" | "apps" | "nothing">,
): Route[] {
  const { projects, auth, inbox, git, mcp, secrets, apps, nothing } = s;
  const cur = (req: Req): Project => projects.of(req);

  /**
   * One Settings area: GET its structured status; POST `{command}` runs that one line
   * through `Commands` (same code as the chat box) and answers `{reply, status}`. The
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
  ): Route[] {
    const admin = spec.commands.some((c) => ADMIN.includes(c)); // as `Commands` itself decides
    const refused = (req: Req, res: ServerResponse): boolean => {
      if (admin && !req.user.admin) {
        sendJson(res, { error: "this is for the server's admin" }, 403);
      } else if (spec.here && !spec.here(cur(req))) {
        sendJson(res, { error: "not available in this app" }, 404);
      } else return false;
      return true;
    };
    const get: RouteHandler = async (req, res) => {
      if (refused(req, res)) return;
      sendJson(res, await spec.status(cur(req)));
    };
    const post: RouteHandler = async (req, res) => {
      if (refused(req, res)) return;
      const command = field(await req.json(), "command").trim();
      const first = command.split(/\s+/)[0];
      if (!spec.commands.includes(first) || (spec.accepts && !spec.accepts(command))) {
        return sendJson(res, { error: `not a command of this area: ${first}` }, 400);
      }
      const p = cur(req);
      const said: string[] = [];
      const collect = async (t: string) => void said.push(t);
      await p.commands.run(command, {
        chat: "",
        kit: nothing,
        admin: req.user.admin,
        via: "web",
        say: collect,
      });
      sendJson(res, { reply: said.join("\n"), status: await spec.status(p) });
    };
    const pattern = new RegExp(`^\\/api\\/${name}$`);
    return [
      [["GET"], pattern, get],
      [["POST"], pattern, post],
    ];
  }

  async function connections(req: Req, res: ServerResponse): Promise<void> {
    if (!req.user.admin) return sendJson(res, { error: "this is for the server's admin" }, 403);
    if (inbox === null && git === null && apps.size === 0) {
      return sendJson(res, { error: "no connections here" }, 404);
    }
    const body: Connections = Object.fromEntries(
      [...apps].map(([name, app]) => [name, app.status()]),
    );
    sendJson(res, body);
  }

  /** One chat app (admin only on a company server), by the name `/api/connections/<app>` uses. */
  async function connect(req: Req, res: ServerResponse): Promise<void> {
    if (!req.user.admin) return sendJson(res, { error: "this is for the server's admin" }, 403);
    const app = apps.get(req.params.app);
    if (app === undefined) return sendJson(res, { error: "no such app" }, 404);
    const body = await req.json();
    if (typeof body.command !== "string") {
      return sendJson(res, { error: "command must be a string" }, 400);
    }
    const reply = await app.command(body.command);
    sendJson(res, { reply, status: app.status() });
  }

  return [
    [
      ["GET"],
      /^\/api\/commands$/,
      async (_, res) => sendJson(res, [...COMMANDS, ...appRows(apps)]),
    ],
    ...area("account", {
      commands: ["/login", "/code", "/logout"],
      status: async (p): Promise<AccountStatus> => {
        const st = await auth.status();
        const logged_in = Boolean(st.loggedIn);
        return {
          logged_in,
          method: auth.usingApiKey() ? "api key" : logged_in ? "subscription" : "none",
          email: logged_in && typeof st.email === "string" ? st.email : "",
          rate_limit: p.orch.rateLimit(),
        };
      },
    }),
    ...area("settings", { commands: ["/settings"], status: (p) => settingsStatus(p.settings) }),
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
