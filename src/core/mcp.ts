import { InvalidValueError, readJson, writeJson } from "../std/compat.ts";
import { redactTokens } from "../std/redact.ts";
import { isJsonObject, isStringMap, type JsonObject } from "../std/stored_files.ts";
import type { McpAccess } from "./domain.ts";
import type { Secrets } from "./secrets.ts";
import type { McpServerView, McpStatus } from "./wire.ts";

export const MAX_SERVERS: number = 100;

export const RESERVED: string = "luxebots";

const SERVER_NAME_PATTERN: RegExp = /^[a-z0-9_-]{1,32}$/;

export type McpWhere =
  | { readonly type: "stdio"; readonly command: string; readonly args: readonly string[] }
  | { readonly type: "http" | "sse"; readonly url: string };

interface Server {
  readonly where: McpWhere;
  readonly on: boolean;
  readonly roles: readonly string[] | "all";
  readonly reads: boolean;
}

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

export function secretNameOf(name: string, type: McpWhere["type"]): string {
  return `${type === "stdio" ? "mcp.env" : "mcp.headers"}:${name}`;
}

function refuseToken(text: string, place: string, secret: string): void {
  if (redactTokens(text) !== text) {
    throw new InvalidValueError(
      `${place} holds a token: keep it as ${secret}, which the web UI sets`,
    );
  }
}

function checkUrl(url: string, secret: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new InvalidValueError("not a valid url");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new InvalidValueError("the url must start with http:// or https://");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new InvalidValueError(
      `the url must not carry a user or password: keep them in ${secret}`,
    );
  }
  refuseToken(url, "the url", secret);
}

function parseStdio(entry: JsonObject): McpWhere {
  const { command } = entry;
  if (typeof command !== "string" || command.trim() === "") {
    throw new InvalidValueError("command is empty");
  }
  const args: unknown = entry.args ?? [];
  if (!Array.isArray(args) || !args.every((argument) => typeof argument === "string")) {
    throw new InvalidValueError("args is not a list of text");
  }
  return { type: "stdio", command, args };
}

function parseWhere(entry: JsonObject): McpWhere {
  const { type, url } = entry;
  if (type === "stdio") return parseStdio(entry);
  if (type !== "http" && type !== "sse") {
    throw new InvalidValueError("type is not stdio, http or sse");
  }
  if (typeof url !== "string" || url === "") throw new InvalidValueError("url is not text");
  return { type, url };
}

function parseRoles(roles: unknown): Server["roles"] {
  if (roles === "all") return roles;
  if (Array.isArray(roles) && roles.every((role) => typeof role === "string" && role !== "")) {
    return roles;
  }
  throw new InvalidValueError('roles is not "all" or a list of names');
}

function parseServer(entry: unknown): Server {
  if (!isJsonObject(entry)) throw new InvalidValueError("expected an object");
  return {
    where: parseWhere(entry),
    on: entry.on !== false,
    roles: parseRoles(entry.roles ?? "all"),
    reads: entry.reads === true,
  };
}

function parseNamedServer(name: string, entry: unknown): Server {
  if (!SERVER_NAME_PATTERN.test(name) || name === RESERVED) {
    throw new InvalidValueError("not a usable name");
  }
  return parseServer(entry);
}

function checkNewName(name: string, servers: ReadonlyMap<string, Server>): void {
  if (!SERVER_NAME_PATTERN.test(name)) {
    throw new InvalidValueError("a name is 1 to 32 of a-z, 0-9, _ and -");
  }
  if (name === RESERVED) throw new InvalidValueError(`${RESERVED} is the harness's own server`);
  if (servers.has(name)) throw new InvalidValueError(`${name} exists: drop it first`);
  if (servers.size >= MAX_SERVERS) throw new InvalidValueError(`at most ${MAX_SERVERS} servers`);
}

function checkWhere(where: McpWhere, secret: string): void {
  if (where.type !== "stdio") {
    checkUrl(where.url, secret);
    return;
  }
  if (where.command.trim() === "") throw new InvalidValueError("a command is needed");
  for (const part of [where.command, ...where.args]) refuseToken(part, "the command", secret);
}

function launchOf(where: McpWhere, secret: Record<string, string> | undefined): McpLaunch {
  if (where.type === "stdio") {
    return {
      type: "stdio",
      command: where.command,
      args: [...where.args],
      ...(secret ? { env: secret } : {}),
    };
  }
  return { type: where.type, url: where.url, ...(secret ? { headers: secret } : {}) };
}

function isForRun(server: Server, access: McpAccess): boolean {
  if (!server.on || (access.readOnly && !server.reads)) return false;
  return server.roles === "all" || server.roles.includes(access.role);
}

export class McpConfig {
  private readonly file: string;
  private readonly secrets: Secrets;

  constructor(file: string, secrets: Secrets) {
    this.file = file;
    this.secrets = secrets;
  }

  status(): McpStatus {
    const servers = [...this.load()].map(([name, server]): McpServerView => {
      const { where } = server;
      const secret = secretNameOf(name, where.type);
      return {
        name,
        type: where.type,
        target: where.type === "stdio" ? [where.command, ...where.args].join(" ") : where.url,
        on: server.on,
        roles: server.roles === "all" ? "all" : [...server.roles],
        reads: server.reads,
        secret,
        secretSet: this.secrets.has(secret),
      };
    });
    return { servers, limit: MAX_SERVERS };
  }

  add(name: string, where: McpWhere): void {
    const servers = this.load();
    checkNewName(name, servers);
    checkWhere(where, secretNameOf(name, where.type));
    servers.set(name, { where, on: true, roles: "all", reads: false });
    this.save(servers);
  }

  setOn(name: string, enabled: boolean): void {
    this.change(name, { on: enabled });
  }

  setRoles(name: string, roles: readonly string[] | "all"): void {
    if (roles !== "all" && roles.length === 0) throw new InvalidValueError("name a role, or all");
    this.change(name, { roles });
  }

  setReads(name: string, reads: boolean): void {
    this.change(name, { reads });
  }

  drop(name: string): boolean {
    const servers = this.load();
    const server = servers.get(name);
    if (server === undefined) return false;
    servers.delete(name);
    this.save(servers);
    this.secrets.drop(secretNameOf(name, server.where.type));
    return true;
  }

  forRun(access: McpAccess): Record<string, McpLaunch> {
    const launches: Record<string, McpLaunch> = {};
    for (const [name, server] of this.load()) {
      if (!isForRun(server, access)) continue;
      const secret = this.stringMapOf(secretNameOf(name, server.where.type));
      launches[name] = launchOf(server.where, secret);
    }
    return launches;
  }

  private load(): Map<string, Server> {
    const loaded = new Map<string, Server>();
    const contents = readJson<unknown>(this.file, null);
    if (contents === null) return loaded;
    const servers: unknown = isJsonObject(contents) ? contents.servers : undefined;
    if (!isJsonObject(servers)) {
      throw new InvalidValueError(`${this.file}: expected {"servers": {…}}`);
    }
    for (const [name, entry] of Object.entries(servers)) {
      try {
        loaded.set(name, parseNamedServer(name, entry));
      } catch (error) {
        if (!(error instanceof InvalidValueError)) throw error;
        throw new InvalidValueError(`${this.file}: server ${name}: ${error.message}`);
      }
    }
    return loaded;
  }

  private save(servers: ReadonlyMap<string, Server>): void {
    const body = Object.fromEntries(
      [...servers].map(([name, server]) => [
        name,
        { ...server.where, on: server.on, roles: server.roles, reads: server.reads },
      ]),
    );
    writeJson(this.file, { servers: body }, { mode: 0o600 });
  }

  private change(name: string, changes: Partial<Pick<Server, "on" | "roles" | "reads">>): void {
    const servers = this.load();
    const server = servers.get(name);
    if (server === undefined) throw new InvalidValueError(`no server named ${name}`);
    servers.set(name, { ...server, ...changes });
    this.save(servers);
  }

  private stringMapOf(secret: string): Record<string, string> | undefined {
    const value = this.secrets.get(secret);
    if (value === null) return undefined;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(value);
    } catch {
      parsed = null;
    }
    if (!isStringMap(parsed)) {
      throw new InvalidValueError(`${secret} is not a JSON object of strings: set it again`);
    }
    return parsed;
  }
}
