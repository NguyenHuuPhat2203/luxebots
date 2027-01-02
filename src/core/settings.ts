import { fileStamp, readJson, writeJson } from "../std/files.ts";
import { decimals } from "../std/text.ts";
import { isRecord, type Json } from "../std/values.ts";
import {
  type Alias,
  type Approval,
  asApproval,
  asCacheTtl,
  asEffort,
  type CacheTtl,
  type Effort,
} from "./domain.ts";

export const WATCHDOG_MODEL: Alias = "haiku";

export const ANSWER_CHECK_MODEL: Alias = "haiku";

export const DEFAULT_PARALLEL: number = 4;

export const APPROVAL_NOTE: Record<Approval, string> = {
  yolo: "every tool call runs without asking",
  exec: "the developer asks before it runs a command or starts a subagent",
  "always-ask": "the developer asks before it writes a file, runs a command or starts a subagent",
};

export interface RemoteConfig {
  readonly on: boolean;
  readonly origins: readonly string[];
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function validRemoteOrigin(raw: string): string | null {
  const trimmed: string = raw.trim();
  if (trimmed === "") return null;
  if (trimmed === "*") return "*";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "" || parsed.origin === "null") return null;
  if (parsed.protocol === "https:") return parsed.origin;
  if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname)) return parsed.origin;
  return null;
}

function cleanOrigins(raw: readonly unknown[]): string[] {
  return [
    ...new Set(
      raw.flatMap((entry: unknown): string[] => {
        if (typeof entry !== "string") return [];
        const valid: string | null = validRemoteOrigin(entry);
        return valid === null ? [] : [valid];
      }),
    ),
  ];
}

interface RoleModel {
  readonly model: string | null;
  readonly effort: Effort | null;
}

interface SavedRole {
  readonly model: string | null;
  readonly effort: string | null;
}

interface SettingsData {
  readonly roles: Readonly<Record<string, SavedRole>>;
  readonly cache?: { readonly ttl: string };
  readonly flows?: { readonly on: boolean };
  readonly approval?: { readonly mode: string };
  readonly watchdog?: { readonly model: string };
  readonly challenge?: { readonly on: boolean };
  readonly cost?: { readonly usd: number };
  readonly daily?: { readonly usd: number };
  readonly parallel?: { readonly agents: number };
  readonly remote?: { readonly on: boolean; readonly origins: readonly string[] };
}

interface CachedSettings {
  readonly stamp: string | null;
  readonly data: SettingsData;
}

const LEGACY_SWITCH_NAMES: ReadonlySet<string> = new Set(["cache", "flows", "approval", "remote"]);

const LEGACY_EXEC_MODE: string = "write";

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function roleEntries(contents: Json): [string, unknown][] {
  const rolesEntry: unknown = contents.roles;
  if (isRecord(rolesEntry) && Object.values(rolesEntry).every(isRecord)) {
    return Object.entries(rolesEntry);
  }
  return Object.entries(contents).filter(([name]) => !LEGACY_SWITCH_NAMES.has(name));
}

function parseRoles(contents: Json): Record<string, SavedRole> {
  const roles: Record<string, SavedRole> = {};
  for (const [name, saved] of roleEntries(contents)) {
    if (!isRecord(saved)) continue;
    roles[name] = { model: textOrNull(saved.model), effort: textOrNull(saved.effort) };
  }
  return roles;
}

function fieldOf(contents: Json, section: string, field: string): unknown {
  const value: unknown = contents[section];
  return isRecord(value) ? value[field] : undefined;
}

function textField(contents: Json, section: string, field: string): string | null {
  return textOrNull(fieldOf(contents, section, field));
}

function positiveField(contents: Json, section: string, field: string): number | null {
  const value: unknown = fieldOf(contents, section, field);
  return typeof value === "number" && value > 0 ? value : null;
}

function flowsSection(contents: Json): SettingsData["flows"] {
  const saved: unknown = fieldOf(contents, "flows", "on");
  return saved === true || saved === "true" ? { on: true } : undefined;
}

function approvalSection(contents: Json): SettingsData["approval"] {
  const mode = textField(contents, "approval", "mode");
  if (mode === null) return undefined;
  return { mode: mode === LEGACY_EXEC_MODE ? "exec" : mode };
}

function challengeSection(contents: Json): SettingsData["challenge"] {
  return fieldOf(contents, "challenge", "on") === false ? { on: false } : undefined;
}

function parallelSection(contents: Json): SettingsData["parallel"] {
  const agents = positiveField(contents, "parallel", "agents");
  return agents !== null && Number.isInteger(agents) ? { agents } : undefined;
}

function remoteSection(contents: Json): SettingsData["remote"] {
  const remote: unknown = contents.remote;
  if (!isRecord(remote)) return undefined;
  const origins: string[] = Array.isArray(remote.origins) ? cleanOrigins(remote.origins) : [];
  const enabled: boolean = remote.on === true;
  return enabled || origins.length > 0 ? { on: enabled, origins } : undefined;
}

function parseSwitches(contents: Json): Omit<SettingsData, "roles"> {
  const ttl = textField(contents, "cache", "ttl");
  const model = textField(contents, "watchdog", "model");
  return {
    cache: ttl === null ? undefined : { ttl },
    flows: flowsSection(contents),
    approval: approvalSection(contents),
    watchdog: model === null ? undefined : { model },
    parallel: parallelSection(contents),
    challenge: challengeSection(contents),
    remote: remoteSection(contents),
  };
}

function parseSettings(contents: Json): SettingsData {
  const cost = positiveField(contents, "cost", "usd");
  const daily = positiveField(contents, "daily", "usd");
  return {
    roles: parseRoles(contents),
    ...parseSwitches(contents),
    cost: cost === null ? undefined : { usd: cost },
    daily: daily === null ? undefined : { usd: daily },
  };
}

function limitLines(data: SettingsData): string[] {
  const lines: string[] = [];
  if (data.watchdog) {
    lines.push(`watchdog: reviews the developer's turns on ${data.watchdog.model}`);
  }
  if (data.challenge) lines.push("challenge: a written report is not challenged on its own");
  if (data.cost) lines.push(`cost: a feature halts over ${decimals(data.cost.usd, 2)} USD`);
  if (data.daily) {
    lines.push(`daily: all agents together may cost ${decimals(data.daily.usd, 2)} USD a day`);
  }
  if (data.parallel) {
    lines.push(`parallel: at most ${data.parallel.agents} of the agents work at once`);
  }
  if (data.remote?.on) {
    const originsText: string =
      data.remote.origins.length > 0 ? data.remote.origins.join(", ") : "no origins";
    lines.push(`remote: on (${originsText})`);
  }
  return lines;
}

function overrideLines(data: SettingsData): string[] {
  const lines: string[] = Object.entries(data.roles).map(
    ([name, saved]) => `${name}: ${saved.model || "-"} / ${saved.effort || "-"}`,
  );
  if (data.cache) lines.push(`cache: conversations stay cached for ${data.cache.ttl}`);
  return lines;
}

export interface RoleModelChoice {
  readonly model: string | null;
  readonly effort?: Effort | null;
}

export class Settings {
  private readonly file: string;
  private readonly unpicked: Approval;
  private cached: CachedSettings | null = null;

  constructor(file: string, unpicked: Approval = "exec") {
    this.file = file;
    this.unpicked = unpicked;
  }

  role(name: string): RoleModel {
    const saved: SavedRole | undefined = this.load().roles[name];
    return { model: saved?.model ?? null, effort: asEffort(saved?.effort) };
  }

  setRoleModel(name: string, { model, effort = null }: RoleModelChoice): void {
    const roles: Record<string, SavedRole> = { ...this.load().roles };
    if (model === null && effort === null) delete roles[name];
    else roles[name] = { model, effort };
    this.save({ roles });
  }

  cacheTtl(): CacheTtl | null {
    return asCacheTtl(this.load().cache?.ttl);
  }

  setCacheTtl(ttl: CacheTtl | null): void {
    this.save({ cache: ttl === null ? undefined : { ttl } });
  }

  flowsOn(): boolean {
    return this.load().flows?.on === true;
  }

  setFlows(enabled: boolean): void {
    this.save({ flows: enabled ? { on: true } : undefined });
  }

  approval(): Approval {
    return this.pickedApproval() ?? this.unpicked;
  }

  pickedApproval(): Approval | null {
    return asApproval(this.load().approval?.mode);
  }

  setApproval(mode: Approval): void {
    this.save({ approval: { mode } });
  }

  watchdog(): string | null {
    return this.load().watchdog?.model ?? null;
  }

  setWatchdog(model: string | null): void {
    this.save({ watchdog: model === null ? undefined : { model } });
  }

  autoChallenge(): boolean {
    return this.load().challenge?.on !== false;
  }

  setAutoChallenge(enabled: boolean): void {
    this.save({ challenge: enabled ? undefined : { on: false } });
  }

  costLimit(): number | null {
    return this.load().cost?.usd ?? null;
  }

  setCostLimit(usd: number | null): void {
    this.save({ cost: usd === null ? undefined : { usd } });
  }

  dailyLimit(): number | null {
    return this.load().daily?.usd ?? null;
  }

  setDailyLimit(usd: number | null): void {
    this.save({ daily: usd === null ? undefined : { usd } });
  }

  parallel(): number | null {
    return this.load().parallel?.agents ?? null;
  }

  setParallel(agents: number | null): void {
    this.save({ parallel: agents === null ? undefined : { agents } });
  }

  remote(): RemoteConfig {
    const saved = this.load().remote;
    return { on: saved?.on === true, origins: saved ? [...saved.origins] : [] };
  }

  setRemote(enabled: boolean, origins?: readonly string[]): void {
    const current = this.load().remote;
    const kept: readonly string[] =
      origins === undefined ? (current?.origins ?? []) : cleanOrigins(origins);
    this.save({ remote: enabled || kept.length > 0 ? { on: enabled, origins: kept } : undefined });
  }

  describe(): string {
    const data: SettingsData = this.load();
    const mode: Approval = asApproval(data.approval?.mode) ?? this.unpicked;
    const overrides: string[] = overrideLines(data);
    if (overrides.length === 0) {
      overrides.push("no overrides: every role uses the model picked in the composer");
    }
    return [
      ...overrides,
      `approval: ${mode}: ${APPROVAL_NOTE[mode]}`,
      `flows: feature flow ${data.flows?.on === true ? "on" : "off"}`,
      ...limitLines(data),
    ].join("\n");
  }

  private save(changes: Partial<SettingsData>): void {
    writeJson(this.file, { ...this.load(), ...changes });
    this.cached = null;
  }

  private load(): SettingsData {
    const stamp: string | null = fileStamp(this.file);
    if (this.cached !== null && this.cached.stamp === stamp) return this.cached.data;
    const contents: unknown = readJson<unknown>(this.file, {});
    const data: SettingsData = parseSettings(isRecord(contents) ? contents : {});
    this.cached = { stamp, data };
    return data;
  }
}
