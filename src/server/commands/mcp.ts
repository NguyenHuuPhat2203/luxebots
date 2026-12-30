import type { Roster } from "../../agents/roster.ts";
import { Role } from "../../core/domain.ts";
import type { McpConfig } from "../../core/mcp.ts";
import {
  type CommandCall,
  type Part,
  refuse,
  reply,
  type Say,
  splitWords,
  unavailableCommands,
} from "./part.ts";

interface McpRequest {
  readonly mcp: McpConfig;
  readonly roster: Roster;
  readonly name: string;
  readonly rest: readonly string[];
  readonly say: Say;
}

type McpHandler = (request: McpRequest) => Promise<boolean>;

const USAGE: string =
  "usage: /mcp [add <name> <command> [args...] | add <name> --url <url> [--sse] | on|off <name> | roles <name> <role,...|all> | reads <name> on|off | drop <name>]";

const ENGINES: string =
  "only Claude's agents get these servers (a role on a Codex or Antigravity model does not); a change applies from the next run; a server's tools are counted once a run uses it";

function serverLine(server: ReturnType<McpConfig["status"]>["servers"][number]): string {
  const kept = server.type === "stdio" ? "environment" : "headers";
  const secret = `${kept} ${server.secretSet ? "set" : "not set"} (${server.secret})`;
  const roles = server.roles === "all" ? "all roles that write" : server.roles.join(", ");
  const reads = server.reads ? " (reads only: read-only roles too)" : "";
  return `- ${server.name}: ${server.type} ${server.target}, ${server.on ? "on" : "off"}, roles ${roles}${reads}; ${secret}`;
}

function listing(mcp: McpConfig): string {
  const { servers, limit } = mcp.status();
  if (servers.length === 0) {
    return `no MCP servers (up to ${limit}): /mcp add <name> <command> [args...] or /mcp add <name> --url <url> [--sse]; ${ENGINES}`;
  }
  return `MCP servers (${servers.length} of ${limit}; ${ENGINES}):\n${servers.map(serverLine).join("\n")}`;
}

function addition(rest: readonly string[]): Parameters<McpConfig["add"]>[1] | null {
  if (rest[0] === "--url") {
    const [, url, flag, ...more] = rest;
    if (!url || more.length > 0 || (flag !== undefined && flag !== "--sse")) return null;
    return { type: flag === "--sse" ? "sse" : "http", url };
  }
  return rest.length > 0 ? { type: "stdio", command: rest[0], args: rest.slice(1) } : null;
}

async function addServer({ mcp, name, rest, say }: McpRequest): Promise<boolean> {
  const where = addition(rest);
  if (where === null) return refuse(say, USAGE);
  mcp.add(name, where);
  return reply(
    say,
    `${name} added: on, for every role that writes; its tools wait for your OK as /settings approval says`,
  );
}

function switchServer(isOn: boolean): McpHandler {
  return async ({ mcp, name, rest, say }: McpRequest): Promise<boolean> => {
    if (rest.length > 0) return refuse(say, USAGE);
    mcp.setOn(name, isOn);
    return reply(say, `${name}: ${isOn ? "on" : "off"}`);
  };
}

async function setRoles({ mcp, roster, name, rest, say }: McpRequest): Promise<boolean> {
  if (rest.length !== 1) return refuse(say, USAGE);
  const known: string[] = [...Object.values(Role), ...roster.load().map((agent) => agent.name)];
  const roles = rest[0] === "all" ? "all" : [...new Set(rest[0].split(",").filter(Boolean))];
  const unknown = roles === "all" ? [] : roles.filter((role) => !known.includes(role));
  if (unknown.length > 0) {
    return refuse(say, `unknown role ${unknown.join(", ")}; roles: ${known.join(", ")}, or all`);
  }
  mcp.setRoles(name, roles);
  return reply(say, `${name}: roles ${roles === "all" ? "all" : roles.join(", ")}`);
}

async function setReads({ mcp, name, rest, say }: McpRequest): Promise<boolean> {
  if (rest.length !== 1 || !/^(on|off)$/.test(rest[0])) return refuse(say, USAGE);
  const isReader = rest[0] === "on";
  mcp.setReads(name, isReader);
  return reply(
    say,
    `${name}: ${isReader ? "read-only roles may use it" : "only roles that write use it"}`,
  );
}

async function dropServer({ mcp, name, rest, say }: McpRequest): Promise<boolean> {
  if (rest.length > 0) return refuse(say, USAGE);
  return mcp.drop(name) ? reply(say, `${name} dropped`) : refuse(say, `no server named ${name}`);
}

const MCP_HANDLERS: Readonly<Record<string, McpHandler>> = {
  add: addServer,
  on: switchServer(true),
  off: switchServer(false),
  roles: setRoles,
  reads: setReads,
  drop: dropServer,
};

async function runMcpCommand(
  mcp: McpConfig,
  roster: Roster,
  argument: string,
  say: Say,
): Promise<boolean> {
  const [verb, name, ...rest] = splitWords(argument);
  if (verb === undefined) return reply(say, listing(mcp));
  if (name === undefined || !Object.hasOwn(MCP_HANDLERS, verb)) return refuse(say, USAGE);
  return MCP_HANDLERS[verb]({ mcp, roster, name, rest, say });
}

export function mcpCommands(mcp: McpConfig | null, roster: Roster): Part {
  if (mcp === null) return unavailableCommands(["/mcp"]);
  return {
    "/mcp": (argument: string, { say }: CommandCall): Promise<boolean> =>
      runMcpCommand(mcp, roster, argument, say),
  };
}
