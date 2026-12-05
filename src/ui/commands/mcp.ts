/** /mcp: the owner's MCP servers for the agents (`core/mcp.ts`). Not on a company server, where a stdio server would run on the server's own machine. */
import type { Roster } from "../../agents/roster.ts";
import { Role } from "../../core/domain.ts";
import type { McpConfig } from "../../core/mcp.ts";
import { type Part, unavailableCommands, words } from "./part.ts";

const USAGE =
  "usage: /mcp [add <name> <command> [args...] | add <name> --url <url> [--sse] | on|off <name> | roles <name> <role,...|all> | reads <name> on|off | drop <name>]";

/** Where it is said which engines honour a server. */
const ENGINES =
  "only Claude's agents get these servers (a role on a Codex or Antigravity model does not); a change applies from the next run; a server's tools are counted once a run uses it";

/** The list: one line per server, never a header or an environment value. */
function listing(mcp: McpConfig): string {
  const { servers, limit } = mcp.status();
  if (servers.length === 0) {
    return `no MCP servers (up to ${limit}): /mcp add <name> <command> [args...] or /mcp add <name> --url <url> [--sse]; ${ENGINES}`;
  }
  const rows = servers.map((s) => {
    const kind = s.type === "stdio" ? "stdio" : s.type;
    const keeps = s.type === "stdio" ? "environment" : "headers";
    const secret = `${keeps} ${s.secret_set ? "set" : "not set"} (${s.secret})`;
    const roles = s.roles === "all" ? "all roles that write" : s.roles.join(", ");
    return `- ${s.name}: ${kind} ${s.target}, ${s.on ? "on" : "off"}, roles ${roles}${s.reads ? " (reads only: read-only roles too)" : ""}; ${secret}`;
  });
  return `MCP servers (${servers.length} of ${limit}; ${ENGINES}):\n${rows.join("\n")}`;
}

/** The command's own words of `/mcp add`: a local server's command and arguments, or `--url`. */
function addition(rest: string[]): Parameters<McpConfig["add"]>[1] | null {
  if (rest[0] === "--url") {
    const [, url, flag, ...more] = rest;
    if (!url || more.length > 0 || (flag !== undefined && flag !== "--sse")) return null;
    return { type: flag === "--sse" ? "sse" : "http", url };
  }
  // ponytail: arguments split on whitespace, so none holds a space; a wrapper script for that
  return rest.length > 0 ? { type: "stdio", command: rest[0], args: rest.slice(1) } : null;
}

export function mcpCommands(mcp: McpConfig | null, roster: Roster): Part {
  if (mcp === null) return unavailableCommands(["/mcp"]);
  return {
    "/mcp": async (arg, { say }) => {
      const [sub, name, ...rest] = words(arg);
      if (sub === undefined) return say(listing(mcp));
      if (sub === "add" && name !== undefined) {
        const where = addition(rest);
        if (where === null) return say(USAGE);
        mcp.add(name, where);
        return say(
          `${name} added: on, for every role that writes; its tools wait for your OK as /settings approval says`,
        );
      }
      if ((sub === "on" || sub === "off") && name !== undefined && rest.length === 0) {
        mcp.setOn(name, sub === "on");
        return say(`${name}: ${sub}`);
      }
      if (sub === "roles" && name !== undefined && rest.length === 1) {
        const known: string[] = [...Object.values(Role), ...roster.load().map((a) => a.name)];
        const roles = rest[0] === "all" ? "all" : [...new Set(rest[0].split(",").filter(Boolean))];
        const unknown = roles === "all" ? [] : roles.filter((r) => !known.includes(r));
        if (unknown.length > 0) {
          return say(`unknown role ${unknown.join(", ")}; roles: ${known.join(", ")}, or all`);
        }
        mcp.setRoles(name, roles);
        return say(`${name}: roles ${roles === "all" ? "all" : roles.join(", ")}`);
      }
      if (
        sub === "reads" &&
        name !== undefined &&
        rest.length === 1 &&
        /^(on|off)$/.test(rest[0])
      ) {
        mcp.setReads(name, rest[0] === "on");
        return say(
          `${name}: ${rest[0] === "on" ? "read-only roles may use it" : "only roles that write use it"}`,
        );
      }
      if (sub === "drop" && name !== undefined && rest.length === 0) {
        return say(mcp.drop(name) ? `${name} dropped` : `no server named ${name}`);
      }
      return say(USAGE);
    },
  };
}
