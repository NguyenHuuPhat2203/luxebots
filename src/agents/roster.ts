/**
 * Custom agents as files: `<home>/agents/<name>/` (see `home`).
 *
 *     SOUL.md, BEHAVIOR.md, …   SOUL.md then every other *.md by name, joined = the system prompt
 *     agent.json (optional)     {"role": "software-engineer"}  → this persona replaces the
 *                               built-in role's
 *                               {"description": "…", "tools": [...]}  → a consultant the
 *                               tech-lead can spawn (no role: not in the gated flow)
 *                               {"department": "…"}  → a department of its own: the
 *                               router sends matching messages here instead of IT
 *
 * Built-in roles ship the same shape under `src/agents/personas/<role>/`; `/agents copy <role>`
 * duplicates one into `<home>/agents/<role>/` to customise it 1:1. Nothing else is
 * special: the prompt is whatever the files say, in full.
 */

import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { asRole, newSubagent, Role, type Subagent } from "../core/domain.ts";
import { homeDir } from "../core/home.ts";
import { compareCodePoints, comparePaths, InvalidValueError } from "../std/compat.ts";
import { CONSULTANTS, loadPersona, PERSONAS, promptFor, READ_TOOLS } from "./agents.ts";

export const IT = "it-department";
const IT_DESCRIPTION =
  "software: this repo and product, features, bugs, code, deploy, technical questions";

/** agent.json: user-written, read at the boundary */
interface Meta {
  role?: string;
  description?: string;
  tools?: string[];
  department?: string;
}

const TEXT_FIELDS = ["role", "description", "department"] as const;

interface CustomAgent {
  readonly name: string;
  readonly prompt: string;
  /** replaces this role's persona; null = consultant only */
  readonly role: Role | null;
  readonly description: string;
  readonly tools: readonly string[];
  /** routing description; null = not a department */
  readonly department: string | null;
}

const ROLES = Object.values(Role).sort(compareCodePoints);

function asSubagent(a: CustomAgent): Subagent {
  return newSubagent({
    name: a.name,
    description: a.description,
    prompt: a.prompt,
    tools: a.tools,
  });
}

/**
 * One folder as an agent: null when it holds no persona (nothing to run); a string is why
 * its `agent.json` cannot be used.
 */
function readAgent(dir: string, name: string): CustomAgent | string | null {
  const prompt = loadPersona(dir);
  if (!prompt) return null;
  const cfg = path.join(dir, "agent.json");
  let meta: Meta = {};
  let role: Role | null = null;
  if (existsSync(cfg)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(cfg, "utf-8"));
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        return "agent.json is not an object";
      }
      meta = parsed as Meta;
      const field = TEXT_FIELDS.find((k) => meta[k] !== undefined && typeof meta[k] !== "string");
      if (field) return `agent.json: ${field} is not text`;
      const tools: unknown = meta.tools;
      if (
        tools !== undefined &&
        !(Array.isArray(tools) && tools.every((t) => typeof t === "string"))
      ) {
        return "agent.json: tools is not a list of names";
      }
      role = meta.role ? asRole(meta.role) : null;
    } catch (e) {
      if (!(e instanceof SyntaxError || e instanceof InvalidValueError)) throw e;
      return `agent.json: ${e.message}`;
    }
  }
  return {
    name,
    prompt,
    role,
    description: meta.description || `${name}: consult for questions in its area`,
    tools: meta.tools?.length ? [...meta.tools] : READ_TOOLS,
    department: meta.department ?? null,
  };
}

export class Roster {
  private readonly path: string;

  constructor(dir?: string) {
    this.path = dir || path.join(homeDir(), "agents");
  }

  /** The agents of the folders that load. */
  load(): CustomAgent[] {
    return this.scan()[0];
  }

  /**
   * Every folder of the roster: the agents that load, and `[folder, why]` for each whose
   * `agent.json` is broken. One bad file costs its own folder, not every turn of the team.
   */
  private scan(): [CustomAgent[], [string, string][]] {
    const agents: CustomAgent[] = [];
    const skipped: [string, string][] = [];
    const dirs = existsSync(this.path)
      ? readdirSync(this.path)
          .filter((n) => statSync(path.join(this.path, n)).isDirectory())
          .sort(comparePaths)
      : [];
    for (const name of dirs) {
      const found = readAgent(path.join(this.path, name), name);
      if (typeof found === "string") skipped.push([name, found]);
      else if (found !== null) agents.push(found);
    }
    return [agents, skipped];
  }

  /** `[name, system prompt]` for a flow role: the custom override if one exists. */
  persona(role: Role): [string, string] {
    for (const a of this.load()) if (a.role === role) return [a.name, a.prompt];
    return [role, promptFor(role)];
  }

  /** Built-in consultants (with custom personas applied) plus custom consultants. */
  consultants(): Subagent[] {
    const custom = this.load();
    const byRole = new Map<Role, CustomAgent>();
    for (const a of custom) if (a.role) byRole.set(a.role, a);
    const team = CONSULTANTS.map((s) => {
      const a = byRole.get(asRole(s.name));
      return a ? asSubagent(a) : s;
    });
    return [...team, ...custom.filter((a) => a.role === null && !a.department).map(asSubagent)];
  }

  /** name → what to route there. IT (the developer) first, then custom departments. */
  departments(): Map<string, string> {
    const out = new Map([[IT, IT_DESCRIPTION]]);
    for (const a of this.load()) if (a.department) out.set(a.name, a.department);
    return out;
  }

  department(name: string): CustomAgent | null {
    return this.load().find((a) => a.department && a.name === name) ?? null;
  }

  /** Duplicate a built-in persona into the roster so the human can edit it. */
  copyTemplate(role: string): string {
    if (!ROLES.some((r) => r === role)) {
      throw new InvalidValueError(`no template ${role}; templates: ${ROLES.join(", ")}`);
    }
    const src = path.join(PERSONAS, role);
    const dst = path.join(this.path, role);
    if (existsSync(dst)) {
      throw new InvalidValueError(`${dst} already exists; edit it or delete it first`);
    }
    cpSync(src, dst, { recursive: true });
    writeFileSync(path.join(dst, "agent.json"), JSON.stringify({ role }, null, 2), "utf-8");
    return dst;
  }

  describe(): string {
    const [custom, skipped] = this.scan();
    const here = this.path.replaceAll("\\", "/");
    const head = `templates: /agents copy <${ROLES.join("|")}> → ${here}/<role>/`;
    const lines = [
      ...custom.map(
        (a) =>
          `${a.name}: ` +
          (a.role ? `persona for ${a.role}` : a.department ? "department" : "consultant") +
          `, ${[...a.prompt].length}ch`,
      ),
      ...skipped.map(([name, why]) => `${name}: skipped, ${why}`),
    ];
    if (lines.length === 0) {
      return `${head}\nno custom agents yet; or add ${here}/<name>/SOUL.md (+ agent.json)`;
    }
    return `${head}\n${lines.join("\n")}`;
  }
}
