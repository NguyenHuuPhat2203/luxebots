/**
 * The MCP servers the owner added for luxebots' agents, kept in `<home>/mcp.json` (mode 0600):
 * how each one starts or where it is, whether it is on, which roles get it and whether it only
 * reads. What would be a secret (the HTTP headers of a remote server, the environment of a
 * local one) is one value of the home's `Secrets` per server, `mcp.headers:<name>` or
 * `mcp.env:<name>` (a JSON object of strings), and never reaches the file, `status` or an error.
 * The file is read at each use, so a change applies to the next run with no restart.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readJson, ValueError } from "../std/compat.ts";
import type { McpAccess } from "./domain.ts";
import { redactTokens } from "./flow.ts";
import type { Secrets } from "./secrets.ts";
import type { McpServerView, McpStatus } from "./wire.ts";

/** At most this many servers (MausBot's limit per bot). */
export const MAX_SERVERS = 100;

/** The name of the harness's own in-process server: no server of the owner's takes it. */
export const RESERVED = "luxebots";

const NAME = /^[a-z0-9_-]{1,32}$/;

/** How a server is reached: started as a process, or an address. */
export type McpWhere =
  | { readonly type: "stdio"; readonly command: string; readonly args: readonly string[] }
  | { readonly type: "http" | "sse"; readonly url: string };

interface Server {
  readonly where: McpWhere;
  readonly on: boolean;
  /** the roles (or custom agents) that get it; "all": every one that writes */
  readonly roles: readonly string[] | "all";
  readonly reads: boolean;
}

/** A server as Claude Code is handed it (`Options.mcpServers`), its secrets in. */
export type McpLaunch =
  | {
      readonly type: "stdio";
      readonly command: string;
      readonly args: string[];
      readonly env?: Record<string, string>;
    }
  | {
      readonly type: "http" | "sse";
      readonly url: string;
      readonly headers?: Record<string, string>;
    };

/** The store's name of what `server` keeps secret: headers for a remote one, environment for a local one. */
export function secretOf(name: string, type: McpWhere["type"]): string {
  return `${type === "stdio" ? "mcp.env" : "mcp.headers"}:${name}`;
}

const isStringMap = (x: unknown): x is Record<string, string> =>
  typeof x === "object" &&
  x !== null &&
  !Array.isArray(x) &&
  Object.values(x).every((v) => typeof v === "string");

/** `text` holds no token a secret should hold instead (`what` says where it was typed). */
function noToken(text: string, what: string, secret: string): void {
  if (redactTokens(text) !== text) {
    throw new ValueError(`${what} holds a token: keep it as ${secret}, which the web UI sets`);
  }
}

function checkUrl(url: string, secret: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ValueError("not a valid url");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ValueError("the url must start with http:// or https://");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new ValueError(`the url must not carry a user or password: keep them in ${secret}`);
  }
  noToken(url, "the url", secret);
}

/** One entry of the file; a ValueError says what is wrong (its server is named by the caller). */
function parseServer(raw: unknown): Server {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ValueError("expected an object");
  }
  const o = raw as Record<string, unknown>;
  let where: McpWhere;
  if (o.type === "http" || o.type === "sse") {
    if (typeof o.url !== "string" || o.url === "") throw new ValueError("url is not text");
    where = { type: o.type, url: o.url };
  } else if (o.type === "stdio") {
    if (typeof o.command !== "string" || o.command.trim() === "") {
      throw new ValueError("command is empty");
    }
    const args = o.args ?? [];
    if (!Array.isArray(args) || !args.every((a) => typeof a === "string")) {
      throw new ValueError("args is not a list of text");
    }
    where = { type: "stdio", command: o.command, args };
  } else {
    throw new ValueError("type is not stdio, http or sse");
  }
  const roles = o.roles ?? "all";
  if (
    roles !== "all" &&
    !(Array.isArray(roles) && roles.every((r) => typeof r === "string" && r !== ""))
  ) {
    throw new ValueError('roles is not "all" or a list of names');
  }
  return {
    where,
    on: o.on !== false,
    roles: roles as Server["roles"],
    reads: o.reads === true,
  };
}

export class McpConfig {
  private readonly file: string;
  private readonly secrets: Secrets;

  /** `file`: `<home>/mcp.json`; `secrets`: where the headers and environments are kept. */
  constructor(file: string, secrets: Secrets) {
    this.file = file;
    this.secrets = secrets;
  }

  /** The servers in the file, in the order they were added; none when it does not exist. */
  private load(): Map<string, Server> {
    const out = new Map<string, Server>();
    const raw = readJson<unknown>(this.file, null);
    if (raw === null) return out;
    const servers = (raw as { servers?: unknown }).servers;
    if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
      throw new ValueError(`${this.file}: expected {"servers": {…}}`);
    }
    for (const [name, entry] of Object.entries(servers)) {
      try {
        if (!NAME.test(name) || name === RESERVED) throw new ValueError("not a usable name");
        out.set(name, parseServer(entry));
      } catch (e) {
        if (!(e instanceof ValueError)) throw e;
        throw new ValueError(`${this.file}: server ${name}: ${e.message}`);
      }
    }
    return out;
  }

  /** Written beside the file, then moved over it: a reader never finds half a file. */
  private save(servers: Map<string, Server>): void {
    const body = Object.fromEntries(
      [...servers].map(([name, s]) => [
        name,
        { ...s.where, on: s.on, roles: s.roles, reads: s.reads },
      ]),
    );
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ servers: body }, null, 2)}\n`, {
      encoding: "utf-8",
      mode: 0o600,
    });
    renameSync(tmp, this.file);
  }

  /** What the owner has added, and how many more may be; no secret. */
  status(): McpStatus {
    const servers = [...this.load()].map(([name, s]): McpServerView => {
      const secret = secretOf(name, s.where.type);
      return {
        name,
        type: s.where.type,
        target:
          s.where.type === "stdio" ? [s.where.command, ...s.where.args].join(" ") : s.where.url,
        on: s.on,
        roles: s.roles === "all" ? "all" : [...s.roles],
        reads: s.reads,
        secret,
        secret_set: this.secrets.get(secret) !== null,
      };
    });
    return { servers, limit: MAX_SERVERS };
  }

  /** A new server, on and for every role that writes; a ValueError says why it is refused. */
  add(name: string, where: McpWhere): void {
    const servers = this.load();
    if (!NAME.test(name)) throw new ValueError("a name is 1 to 32 of a-z, 0-9, _ and -");
    if (name === RESERVED) throw new ValueError(`${RESERVED} is the harness's own server`);
    if (servers.has(name)) throw new ValueError(`${name} exists: drop it first`);
    if (servers.size >= MAX_SERVERS) throw new ValueError(`at most ${MAX_SERVERS} servers`);
    const secret = secretOf(name, where.type);
    if (where.type === "stdio") {
      if (where.command.trim() === "") throw new ValueError("a command is needed");
      for (const part of [where.command, ...where.args]) noToken(part, "the command", secret);
    } else {
      checkUrl(where.url, secret);
    }
    servers.set(name, { where, on: true, roles: "all", reads: false });
    this.save(servers);
  }

  /** Changes one server; a ValueError when none has that name. */
  private change(name: string, patch: Partial<Pick<Server, "on" | "roles" | "reads">>): void {
    const servers = this.load();
    const s = servers.get(name);
    if (s === undefined) throw new ValueError(`no server named ${name}`);
    servers.set(name, { ...s, ...patch });
    this.save(servers);
  }

  setOn(name: string, on: boolean): void {
    this.change(name, { on });
  }

  setRoles(name: string, roles: readonly string[] | "all"): void {
    if (roles !== "all" && roles.length === 0) throw new ValueError("name a role, or all");
    this.change(name, { roles });
  }

  setReads(name: string, reads: boolean): void {
    this.change(name, { reads });
  }

  /** Forgets a server and its headers or environment; whether there was one. */
  drop(name: string): boolean {
    const servers = this.load();
    const s = servers.get(name);
    if (s === undefined) return false;
    servers.delete(name);
    this.save(servers);
    this.secrets.drop(secretOf(name, s.where.type));
    return true;
  }

  /** A secret as the JSON object of strings it is; undefined when none is kept. */
  private mapOf(secret: string): Record<string, string> | undefined {
    const raw = this.secrets.get(secret);
    if (raw === null) return undefined;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {} // not JSON: refused below like any other value of the wrong shape
    if (!isStringMap(parsed)) {
      throw new ValueError(`${secret} is not a JSON object of strings: set it again`);
    }
    return parsed;
  }

  /**
   * The servers a run gets, by name, with their secrets: those that are on, name the run's role
   * (or list "all") and, for a run that can change nothing, say they only read.
   */
  forRun(access: McpAccess): Record<string, McpLaunch> {
    const out: Record<string, McpLaunch> = {};
    for (const [name, s] of this.load()) {
      if (!s.on || (s.roles !== "all" && !s.roles.includes(access.role))) continue;
      if (access.read_only && !s.reads) continue;
      const w = s.where;
      const secret = this.mapOf(secretOf(name, w.type));
      out[name] =
        w.type === "stdio"
          ? {
              type: "stdio",
              command: w.command,
              args: [...w.args],
              ...(secret ? { env: secret } : {}),
            }
          : { type: w.type, url: w.url, ...(secret ? { headers: secret } : {}) };
    }
    return out;
  }
}
