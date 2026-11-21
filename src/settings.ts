/**
 * Per-role model/effort overrides, and how long agents' conversations stay cached, edited
 * from the chat box with /settings.
 *
 * Precedence when a role is spawned: this file > the feature's (or lobby's) picked model.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const ALIASES: Record<string, string> = {
  sonnet: "claude-sonnet-5-5",
  opus: "claude-opus-5-5",
  haiku: "claude-haiku-5-5",
};
export const EFFORTS = ["low", "medium", "high"] as const;
export const TTLS = ["5m", "1h"] as const;
const CACHE = "cache"; // the key holding {"ttl": ...}; every other key is a role

export interface RoleModel {
  readonly model: string | null;
  readonly effort: string | null;
}

type Data = Record<string, Record<string, string | null>>;

export class Settings {
  private path: string;

  constructor(file: string) {
    this.path = file;
  }

  role(name: string): RoleModel {
    const d = this.load()[name] ?? {};
    return { model: d.model ?? null, effort: d.effort ?? null };
  }

  set(name: string, model: string | null, effort: string | null = null): void {
    const data = this.load();
    if (model === null && effort === null) {
      delete data[name];
    } else {
      const m = model ?? "";
      data[name] = { model: Object.hasOwn(ALIASES, m) ? (ALIASES[m] as string) : model, effort };
    }
    this.save(data);
  }

  /**
   * How long an agent's conversation stays in the prompt cache: "5m", "1h", or null for
   * Claude Code's default (an hour on a subscription within its usage, else 5m).
   */
  cacheTtl(): string | null {
    return this.load()[CACHE]?.ttl ?? null;
  }

  setCacheTtl(ttl: string | null): void {
    const data = this.load();
    if (ttl === null) delete data[CACHE];
    else data[CACHE] = { ttl };
    this.save(data);
  }

  describe(): string {
    const data = this.load();
    const entries = Object.entries(data);
    if (entries.length === 0) {
      return "no overrides: every role uses the model picked in the composer";
    }
    return entries
      .map(([r, v]) =>
        r === CACHE
          ? `cache: conversations stay cached for ${v.ttl ?? "None"}`
          : `${r}: ${v.model || "-"} / ${v.effort || "-"}`,
      )
      .join("\n");
  }

  private save(data: Data): void {
    mkdirSync(path.dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(data, null, 2), "utf-8");
  }

  private load(): Data {
    if (!existsSync(this.path)) return {};
    return JSON.parse(readFileSync(this.path, "utf-8"));
  }
}
