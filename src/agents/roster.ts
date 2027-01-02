import { cpSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { asRole, newSubagent, Role, type Subagent } from "../core/domain.ts";
import { homeDir } from "../core/home.ts";
import type { SquadKind } from "../core/wire.ts";
import { InvalidValueError } from "../std/errors.ts";
import { writeJson } from "../std/files.ts";
import { compareCodePoints, comparePaths } from "../std/text.ts";
import {
  CONSULTANTS,
  loadPersona,
  PERSONAS,
  promptFor,
  READ_TOOLS,
  SQUAD_SEATS,
} from "./agents.ts";

export const IT_DEPARTMENT = "it-department";

const IT_DESCRIPTION =
  "software: this repo and product, features, bugs, code, deploy, technical questions";

interface AgentFile {
  role?: string;
  description?: string;
  tools?: string[];
  department?: string;
}

const AGENT_FILE = "agent.json";
const TEXT_FIELDS = ["role", "description", "department"] as const;

interface CustomAgent {
  readonly name: string;
  readonly prompt: string;
  readonly role: Role | null;
  readonly description: string;
  readonly tools: readonly string[];
  readonly department: string | null;
}

export interface Persona {
  readonly name: string;
  readonly prompt: string;
}

interface Broken {
  readonly broken: string;
}

interface Skipped {
  readonly folder: string;
  readonly why: string;
}

interface Scan {
  readonly agents: CustomAgent[];
  readonly skipped: Skipped[];
}

type Loaded = { readonly agent: CustomAgent } | Broken | null;

const ROLES = Object.values(Role).sort(compareCodePoints);

function asSubagent(custom: CustomAgent): Subagent {
  return newSubagent({
    name: custom.name,
    description: custom.description,
    prompt: custom.prompt,
    tools: custom.tools,
  });
}

function isNameList(value: unknown): boolean {
  return Array.isArray(value) && value.every((name) => typeof name === "string");
}

function checkedAgentFile(parsed: unknown): { meta: AgentFile } | Broken {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { broken: `${AGENT_FILE} is not an object` };
  }
  const meta = parsed as AgentFile;
  const field = TEXT_FIELDS.find((key) => meta[key] !== undefined && typeof meta[key] !== "string");
  if (field) return { broken: `${AGENT_FILE}: ${field} is not text` };
  if (meta.tools !== undefined && !isNameList(meta.tools)) {
    return { broken: `${AGENT_FILE}: tools is not a list of names` };
  }
  return { meta };
}

function readAgentFile(file: string): { meta: AgentFile; role: Role | null } | Broken {
  if (!existsSync(file)) return { meta: {}, role: null };
  try {
    const checked = checkedAgentFile(JSON.parse(readFileSync(file, "utf-8")));
    if ("broken" in checked) return checked;
    return { meta: checked.meta, role: checked.meta.role ? asRole(checked.meta.role) : null };
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof InvalidValueError)) throw error;
    return { broken: `${AGENT_FILE}: ${error.message}` };
  }
}

function readAgent(folder: string, name: string): Loaded {
  const prompt = loadPersona(folder);
  if (!prompt) return null;
  const file = readAgentFile(path.join(folder, AGENT_FILE));
  if ("broken" in file) return file;
  const { meta, role } = file;
  return {
    agent: {
      name,
      prompt,
      role,
      description: meta.description || `${name}: consult for questions in its area`,
      tools: meta.tools?.length ? [...meta.tools] : READ_TOOLS,
      department: meta.department ?? null,
    },
  };
}

function stampOf(folder: string): string {
  return readdirSync(folder)
    .filter((name) => name.endsWith(".md") || name === AGENT_FILE)
    .sort(compareCodePoints)
    .map((name) => {
      const { mtimeMs, size } = statSync(path.join(folder, name));
      return `${name}:${mtimeMs}:${size}`;
    })
    .join("|");
}

function kindOf(custom: CustomAgent): string {
  if (custom.role) return `persona for ${custom.role}`;
  return custom.department ? "department" : "consultant";
}

export class Roster {
  private readonly path: string;
  private readonly cache = new Map<string, { stamp: string; loaded: Loaded }>();

  constructor(dir?: string) {
    this.path = dir || path.join(homeDir(), "agents");
  }

  load(): CustomAgent[] {
    return this.scan().agents;
  }

  private folders(): string[] {
    if (!existsSync(this.path)) return [];
    return readdirSync(this.path)
      .filter((name) => statSync(path.join(this.path, name)).isDirectory())
      .sort(comparePaths);
  }

  private loadedOf(name: string): Loaded {
    const folder = path.join(this.path, name);
    const stamp = stampOf(folder);
    const known = this.cache.get(name);
    if (known?.stamp === stamp) return known.loaded;
    const loaded = readAgent(folder, name);
    this.cache.set(name, { stamp, loaded });
    return loaded;
  }

  private scan(): Scan {
    const agents: CustomAgent[] = [];
    const skipped: Skipped[] = [];
    for (const folder of this.folders()) {
      const loaded = this.loadedOf(folder);
      if (loaded === null) continue;
      if ("broken" in loaded) skipped.push({ folder, why: loaded.broken });
      else agents.push(loaded.agent);
    }
    return { agents, skipped };
  }

  persona(role: Role, squad: SquadKind = "software"): Persona {
    const custom = this.load().find((agent) => agent.role === role);
    if (custom) return { name: custom.name, prompt: custom.prompt };
    const folders = SQUAD_SEATS[squad][role]?.personas ?? [role];
    return { name: role, prompt: folders.map(promptFor).join("\n\n") };
  }

  consultants(): Subagent[] {
    const custom = this.load();
    const byRole = new Map<Role, CustomAgent>();
    for (const agent of custom) if (agent.role) byRole.set(agent.role, agent);
    const team = CONSULTANTS.map((subagent) => {
      const replacement = byRole.get(asRole(subagent.name));
      return replacement ? asSubagent(replacement) : subagent;
    });
    const extras = custom.filter((agent) => agent.role === null && !agent.department);
    return [...team, ...extras.map(asSubagent)];
  }

  departments(): Map<string, string> {
    const departments = new Map([[IT_DEPARTMENT, IT_DESCRIPTION]]);
    for (const agent of this.load()) {
      if (agent.department) departments.set(agent.name, agent.department);
    }
    return departments;
  }

  department(name: string): CustomAgent | null {
    return this.load().find((agent) => agent.department && agent.name === name) ?? null;
  }

  copyTemplate(role: string): string {
    if (!ROLES.some((known) => known === role)) {
      throw new InvalidValueError(`no template ${role}; templates: ${ROLES.join(", ")}`);
    }
    const source = path.join(PERSONAS, role);
    const target = path.join(this.path, role);
    if (existsSync(target)) {
      throw new InvalidValueError(`${target} already exists; edit it or delete it first`);
    }
    cpSync(source, target, { recursive: true });
    writeJson(path.join(target, AGENT_FILE), { role });
    return target;
  }

  describe(): string {
    const { agents, skipped } = this.scan();
    const here = this.path.replaceAll("\\", "/");
    const head = `templates: /agents copy <${ROLES.join("|")}> → ${here}/<role>/`;
    const lines = [
      ...agents.map((agent) => `${agent.name}: ${kindOf(agent)}, ${[...agent.prompt].length}ch`),
      ...skipped.map(({ folder, why }) => `${folder}: skipped, ${why}`),
    ];
    if (lines.length === 0) {
      return `${head}\nno custom agents yet; or add ${here}/<name>/SOUL.md (+ agent.json)`;
    }
    return `${head}\n${lines.join("\n")}`;
  }
}
