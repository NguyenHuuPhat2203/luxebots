/**
 * Per-role model/effort overrides, and how long agents' conversations stay cached, edited
 * from the chat box with /settings.
 *
 * Precedence when a role is spawned: this file > the feature's (or lobby's) picked model.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readJson } from "./compat.ts";
import {
  type Approval,
  asApproval,
  asEffort,
  asTtl,
  type Effort,
  modelOf,
  type Ttl,
} from "./domain.ts";

const CACHE = "cache"; // the key holding {"ttl": ...}
const FLOWS = "flows"; // the key holding {"on": "true"}
const APPROVAL = "approval"; // the key holding {"mode": ...}; every other key is a role

/** What an approval mode means, as `/settings` says it. */
export const APPROVAL_NOTE: Record<Approval, string> = {
  yolo: "every tool call runs without asking",
  write: "the developer asks before it runs a command or starts a subagent",
  "always-ask": "the developer asks before it writes a file, runs a command or starts a subagent",
};

interface RoleModel {
  readonly model: string | null;
  readonly effort: Effort | null;
}

type Data = Record<string, Record<string, string | null>>;

export class Settings {
  private path: string;

  constructor(file: string) {
    this.path = file;
  }

  role(name: string): RoleModel {
    const d = this.load()[name] ?? {};
    return { model: d.model ?? null, effort: asEffort(d.effort) };
  }

  set(name: string, model: string | null, effort: Effort | null = null): void {
    const data = this.load();
    if (model === null && effort === null) {
      delete data[name];
    } else {
      data[name] = { model: modelOf(model ?? "") ?? model, effort };
    }
    this.save(data);
  }

  /**
   * How long an agent's conversation stays in the prompt cache: "5m", "1h", or null for
   * Claude Code's default (an hour on a subscription within its usage, else 5m).
   */
  cacheTtl(): Ttl | null {
    return asTtl(this.load()[CACHE]?.ttl);
  }

  setCacheTtl(ttl: Ttl | null): void {
    const data = this.load();
    if (ttl === null) delete data[CACHE];
    else data[CACHE] = { ttl };
    this.save(data);
  }

  /** Whether the gated feature flow is on: only when saved so, off when the file says nothing. */
  flows(): boolean {
    return this.load()[FLOWS]?.on === "true";
  }

  setFlows(on: boolean): void {
    const data = this.load();
    if (on) data[FLOWS] = { on: "true" };
    else delete data[FLOWS];
    this.save(data);
  }

  /** Which tool calls of a chat's developer wait for a human: `yolo` (none) unless saved otherwise. */
  approval(): Approval {
    return asApproval(this.load()[APPROVAL]?.mode) ?? "yolo";
  }

  setApproval(mode: Approval): void {
    const data = this.load();
    if (mode === "yolo") delete data[APPROVAL];
    else data[APPROVAL] = { mode };
    this.save(data);
  }

  describe(): string {
    const data = this.load();
    const lines = Object.entries(data)
      .filter(([r]) => r !== FLOWS && r !== APPROVAL)
      .map(([r, v]) =>
        r === CACHE
          ? `cache: conversations stay cached for ${v.ttl ?? "None"}`
          : `${r}: ${v.model || "-"} / ${v.effort || "-"}`,
      );
    const mode = this.approval();
    const tail = [
      ...(mode === "yolo" ? [] : [`approval: ${mode}: ${APPROVAL_NOTE[mode]}`]),
      `flows: feature flow ${this.flows() ? "on" : "off"}`,
    ];
    if (lines.length === 0) {
      return ["no overrides: every role uses the model picked in the composer", ...tail].join("\n");
    }
    return [...lines, ...tail].join("\n");
  }

  private save(data: Data): void {
    mkdirSync(path.dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(data, null, 2), "utf-8");
  }

  private load(): Data {
    return readJson<Data>(this.path, {});
  }
}
