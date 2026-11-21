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
 * Built-in roles ship the same shape under `src/personas/<role>/`; `/agents copy <role>`
 * duplicates one into `<home>/agents/<role>/` to customise it 1:1. Nothing else is
 * special: the prompt is whatever the files say, in full.
 */

import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadPersona, PERSONAS, promptFor, READ_TOOLS, TEAM } from "./agents.ts";
import { comparePaths, ValueError } from "./compat.ts";
import { asRole, newSubagent, Role, type Subagent } from "./domain.ts";
import { home } from "./home.ts";

export const IT = "it-department";
export const IT_DESCRIPTION =
  "software: this repo and product, features, bugs, code, deploy, technical questions";

/** agent.json: user-written, read at the boundary */
interface Meta {
  role?: string;
  description?: string;
  tools?: string[];
  department?: string;
}

export interface CustomAgent {
  readonly name: string;
  readonly prompt: string;
  /** replaces this role's persona; null = consultant only */
  readonly role: Role | null;
  readonly description: string;
  readonly tools: readonly string[];
  /** routing description; null = not a department */
  readonly department: string | null;
}

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const ROLES = Object.values(Role).sort(byCodePoint);

function sub(a: CustomAgent): Subagent {
  return newSubagent({
    name: a.name,
    description: a.description,
    prompt: a.prompt,
    tools: a.tools,
  });
}

export class Roster {
  private readonly path: string;

  constructor(dir?: string) {
    this.path = dir || path.join(home(), "agents");
  }

  load(): CustomAgent[] {
    const out: CustomAgent[] = [];
    const dirs = existsSync(this.path)
      ? readdirSync(this.path)
          .filter((n) => statSync(path.join(this.path, n)).isDirectory())
          .sort(comparePaths)
      : [];
    for (const name of dirs) {
      const d = path.join(this.path, name);
      const cfg = path.join(d, "agent.json");
      const meta: Meta = existsSync(cfg) ? JSON.parse(readFileSync(cfg, "utf-8")) : {};
      const prompt = loadPersona(d);
      if (!prompt) continue;
      out.push({
        name,
        prompt,
        role: meta.role ? asRole(meta.role) : null,
        description: meta.description || `${name}: consult for questions in its area`,
        tools: meta.tools?.length ? [...meta.tools] : READ_TOOLS,
        department: meta.department ?? null,
      });
    }
    return out;
  }

  /** `[name, system prompt]` for a flow role: the custom override if one exists. */
  persona(role: Role): [string, string] {
    for (const a of this.load()) if (a.role === role) return [a.name, a.prompt];
    return [role, promptFor(role)];
  }

  /** Built-in consultants (with custom personas applied) plus custom consultants. */
  team(): Subagent[] {
    const custom = this.load();
    const byRole = new Map<Role, CustomAgent>();
    for (const a of custom) if (a.role) byRole.set(a.role, a);
    const team = TEAM.map((s) => {
      const a = byRole.get(asRole(s.name));
      return a ? sub(a) : s;
    });
    return [...team, ...custom.filter((a) => a.role === null && !a.department).map(sub)];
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
    const src = path.join(PERSONAS, role);
    const dst = path.join(this.path, role);
    if (!existsSync(src) || !statSync(src).isDirectory()) {
      throw new ValueError(`no template ${role}; templates: ${ROLES.join(", ")}`);
    }
    if (existsSync(dst)) {
      throw new ValueError(`${dst} already exists; edit it or delete it first`);
    }
    cpSync(src, dst, { recursive: true });
    writeFileSync(path.join(dst, "agent.json"), JSON.stringify({ role }, null, 2), "utf-8");
    return dst;
  }

  describe(): string {
    const custom = this.load();
    const here = this.path.replaceAll("\\", "/");
    const head = `templates: /agents copy <${ROLES.join("|")}> → ${here}/<role>/`;
    if (custom.length === 0) {
      return `${head}\nno custom agents yet; or add ${here}/<name>/SOUL.md (+ agent.json)`;
    }
    const lines = custom.map(
      (a) =>
        `${a.name}: ` +
        (a.role ? `persona for ${a.role}` : a.department ? "department" : "consultant") +
        `, ${[...a.prompt].length}ch`,
    );
    return `${head}\n${lines.join("\n")}`;
  }
}
