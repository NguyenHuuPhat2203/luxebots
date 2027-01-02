import { CREW } from "../../agents/lobby_agents.ts";
import type { Roster } from "../../agents/roster.ts";
import { GOOGLE_MODELS, isGoogle } from "../../brains/antigravity.ts";
import { isOpenAI } from "../../brains/codex.ts";
import {
  APPROVALS,
  asApproval,
  asCacheTtl,
  asEffort,
  CODER_ROLES,
  EFFORTS,
  Role,
} from "../../core/domain.ts";
import {
  APPROVAL_NOTE,
  DEFAULT_PARALLEL,
  type Settings,
  validRemoteOrigin,
  WATCHDOG_MODEL,
} from "../../core/settings.ts";
import type { SettingsStatus } from "../../core/wire.ts";
import { DEFAULT_LIMITS } from "../../orchestrator/state.ts";
import type { Trust } from "../../repo/trust.ts";
import {
  type CommandCall,
  type Part,
  refuse,
  reply,
  type Say,
  splitFirstWord,
  splitWords,
} from "./part.ts";

interface SettingsRequest {
  readonly settings: Settings;
  readonly words: readonly string[];
  readonly say: Say;
  readonly onFlowsTurnedOn: () => Promise<void>;
}

type SettingsHandler = (request: SettingsRequest) => Promise<boolean>;

const ANTHROPIC_PREFIX: string = "anthropic/";
const USD_AMOUNT: RegExp = /^\$?(\d+(?:\.\d+)?)$/;
const PARALLEL_AGENTS: RegExp = /^[1-9]\d?$/;
const ROLE_NAMES: readonly string[] = Object.values(Role);

function isOnOrOff(value: string): value is "on" | "off" {
  return value === "on" || value === "off";
}

function isCoderRole(name: string): boolean {
  return [...CODER_ROLES].some((role) => role === name);
}

function usdIn(argument: string): number | null {
  const amount = Number(USD_AMOUNT.exec(argument)?.[1]);
  return amount > 0 ? amount : null;
}

function describeSettings({ settings, say }: SettingsRequest): Promise<boolean> {
  return reply(say, settings.describe());
}

function setCache(request: SettingsRequest): Promise<boolean> {
  const argument = request.words[1] ?? "";
  const ttl = asCacheTtl(argument);
  if (ttl === null && argument !== "default") {
    const usage = "usage: /settings cache 1h | 5m | default (Claude Code's own choice)";
    return refuse(request.say, usage);
  }
  request.settings.setCacheTtl(ttl);
  return describeSettings(request);
}

async function setFlows(request: SettingsRequest): Promise<boolean> {
  const argument = request.words[1] ?? "";
  if (!isOnOrOff(argument)) {
    return refuse(
      request.say,
      "usage: /settings flows on | off (the gated feature flow; off by default)",
    );
  }
  const wasOn = request.settings.flowsOn();
  request.settings.setFlows(argument === "on");
  if (!wasOn && argument === "on") await request.onFlowsTurnedOn();
  return describeSettings(request);
}

function setApproval({ settings, words: [, argument], say }: SettingsRequest): Promise<boolean> {
  const mode = asApproval(argument);
  if (mode === null) {
    return refuse(
      say,
      `usage: /settings approval ${APPROVALS.join(" | ")} (which tool calls of the developer ` +
        `wait for you; now ${settings.approval()})`,
    );
  }
  settings.setApproval(mode);
  return reply(say, `approval: ${mode}: ${APPROVAL_NOTE[mode]}`);
}

function setWatchdog(request: SettingsRequest): Promise<boolean> {
  const [, argument = "", model] = request.words;
  if (!isOnOrOff(argument)) {
    return refuse(
      request.say,
      "usage: /settings watchdog on [model] | off (a cheap reviewer reads the developer's " +
        `turn as it runs and steers it; off by default, ${WATCHDOG_MODEL} unless a model is named)`,
    );
  }
  const named = model?.replace(/^anthropic\//, "");
  const { settings } = request;
  settings.setWatchdog(
    argument === "off" ? null : (named ?? settings.watchdog() ?? WATCHDOG_MODEL),
  );
  return describeSettings(request);
}

function setChallenge(request: SettingsRequest): Promise<boolean> {
  const [, argument = ""] = request.words;
  if (!isOnOrOff(argument)) {
    return refuse(
      request.say,
      "usage: /settings challenge on | off (in an analysis, a second agent challenges a report" +
        " as soon as it is written; on by default)",
    );
  }
  request.settings.setAutoChallenge(argument === "on");
  return describeSettings(request);
}

async function setCostLimit({
  settings,
  words: [, argument = ""],
  say,
}: SettingsRequest): Promise<boolean> {
  const usd = usdIn(argument);
  if (argument !== "default" && usd === null) {
    return refuse(
      say,
      "usage: /settings cost <usd> | default (a feature that costs more halts, and /retry lets" +
        ` it spend that much again; default ${DEFAULT_LIMITS.maxCostUsd} USD)`,
    );
  }
  settings.setCostLimit(usd);
  return reply(say, `${settings.describe()}\n(for features started or retried from now on)`);
}

function setDailyLimit(request: SettingsRequest): Promise<boolean> {
  const argument = request.words[1] ?? "";
  const usd = usdIn(argument);
  if (argument !== "off" && usd === null) {
    return refuse(
      request.say,
      "usage: /settings daily <usd> | off (what all agents together may cost in a day: over it" +
        " features wait until tomorrow and chats are told so; off by default)",
    );
  }
  request.settings.setDailyLimit(usd);
  return describeSettings(request);
}

function setParallel(request: SettingsRequest): Promise<boolean> {
  const argument = request.words[1] ?? "";
  if (argument !== "default" && !PARALLEL_AGENTS.test(argument)) {
    return refuse(
      request.say,
      "usage: /settings parallel <1-99> | default (how many agents work at once, over every project:" +
        " a feature's wait their turn, a chat takes a place but never waits for one;" +
        ` default ${DEFAULT_PARALLEL}, no limit on a company server)`,
    );
  }
  request.settings.setParallel(argument === "default" ? null : Number(argument));
  return describeSettings(request);
}

function isKnownWho(who: string): boolean {
  return ROLE_NAMES.includes(who) || CREW.some((member) => member.name === who);
}

function setRole(request: SettingsRequest): Promise<boolean> {
  const { settings, words: given, say } = request;
  const [who, model, effort] = given;
  if (!isKnownWho(who)) {
    const crew = CREW.map((member) => member.name).join(", ");
    return refuse(say, `unknown role ${who}; roles: ${ROLE_NAMES.join(", ")}; subagents: ${crew}`);
  }
  if (given.length === 1 || model === "default") {
    settings.setRoleModel(who, { model: null });
    return reply(say, `${who}: back to the composer's model`);
  }
  if (given.length > 2 && asEffort(effort) === null) {
    return refuse(say, `effort must be one of ${EFFORTS.join(", ")}`);
  }
  if ((isOpenAI(model) || isGoogle(model)) && (isCoderRole(who) || !ROLE_NAMES.includes(who))) {
    const readers = ROLE_NAMES.filter((role) => !isCoderRole(role)).join(", ");
    const [provider] = model.split("/");
    return refuse(say, `${provider} only reads here, it never writes: one of ${readers}`);
  }
  const bare = model.startsWith(ANTHROPIC_PREFIX) ? model.slice(ANTHROPIC_PREFIX.length) : model;
  settings.setRoleModel(who, { model: bare, effort: asEffort(effort) });
  return describeSettings(request);
}

const REMOTE_USAGE: string =
  "usage: /settings remote on <origin...> | off (allow mobile web access from https://..., " +
  "http://localhost[:port], http://127.0.0.1[:port], http://[::1][:port], or *)";

function setRemote({ settings, words, say }: SettingsRequest): Promise<boolean> {
  const mode: string = words[1] ?? "";
  if (mode === "off") {
    settings.setRemote(false);
    return describeSettings({
      settings,
      words,
      say,
      onFlowsTurnedOn: async (): Promise<void> => {},
    });
  }
  if (mode !== "on") return refuse(say, REMOTE_USAGE);
  const rawOrigins: readonly string[] = words.slice(2);
  if (rawOrigins.length === 0) {
    const existing = settings.remote().origins;
    if (existing.length === 0) return refuse(say, REMOTE_USAGE);
    settings.setRemote(true);
    return describeSettings({
      settings,
      words,
      say,
      onFlowsTurnedOn: async (): Promise<void> => {},
    });
  }
  const normalized: string[] = [];
  for (const raw of rawOrigins) {
    const valid: string | null = validRemoteOrigin(raw);
    if (valid === null) return refuse(say, `invalid origin ${raw}: ${REMOTE_USAGE}`);
    normalized.push(valid);
  }
  settings.setRemote(true, normalized);
  return describeSettings({ settings, words, say, onFlowsTurnedOn: async (): Promise<void> => {} });
}

const SETTINGS_HANDLERS: Readonly<Record<string, SettingsHandler>> = {
  cache: setCache,
  flows: setFlows,
  approval: setApproval,
  watchdog: setWatchdog,
  challenge: setChallenge,
  cost: setCostLimit,
  daily: setDailyLimit,
  parallel: setParallel,
  remote: setRemote,
};

function settingsHandler(first: string | undefined): SettingsHandler {
  if (first === undefined) return describeSettings;
  return Object.hasOwn(SETTINGS_HANDLERS, first) ? SETTINGS_HANDLERS[first] : setRole;
}

interface ShownListing {
  hash: string;
}

async function trustListing(trust: Trust, shown: ShownListing, say: Say): Promise<boolean> {
  const listed = trust.listing();
  shown.hash = listed.hash;
  const holds = listed.holds.map((held) => `- ${held}`);
  const state = trust.isTrusted
    ? "this folder is trusted: what it holds counts (`/trust off` takes that back)."
    : "this folder is not trusted: what it holds is left out, and what executes waits for your OK. `/trust on` once you have read it.";
  const why = trust.isTrusted ? trust.refusal() : null;
  const advice = trust.checkerAdvice;
  return reply(
    say,
    [
      state,
      ...(why !== null ? [`Its checks do not run: ${why}.`] : []),
      ...(trust.isTrusted && trust.hasUnusedCheckers
        ? ["The checkers listed below are not in use yet: `/trust on` uses them."]
        : []),
      holds.length > 0
        ? `It holds:\n${holds.join("\n")}`
        : "It holds nothing an agent would read or run.",
      ...(advice !== null ? [advice] : []),
    ].join("\n"),
  );
}

async function runTrustCommand(
  { trust, shown }: { trust: Trust; shown: ShownListing },
  argument: string,
  say: Say,
): Promise<boolean> {
  if (isOnOrOff(argument)) {
    if (argument === "off") trust.revoke();
    else if (!trust.grant(shown.hash)) {
      await say(
        "not trusted yet: what this folder holds was not listed here, or changed since. Read it below, then `/trust on` again.",
      );
      return trustListing(trust, shown, say);
    }
    return reply(
      say,
      argument === "on"
        ? "trusted: this folder's CLAUDE.md, .claude/ and checks count from the next turn, and what executes is asked about as /settings approval says"
        : "not trusted: this folder's CLAUDE.md, .claude/ and checks are left out, and what executes waits for your OK",
    );
  }
  if (argument !== "") return refuse(say, "usage: /trust [on | off]");
  return trustListing(trust, shown, say);
}

function runAgentsCommand(roster: Roster, argument: string, say: Say): Promise<boolean> {
  const [verb, role] = splitFirstWord(argument);
  if (verb !== "copy") return reply(say, roster.describe());
  const folder = roster.copyTemplate(role.trim());
  return reply(say, `copied to ${folder}: edit SOUL.md / BEHAVIOR.md there; it is live now`);
}

export function setupCommands(
  settings: Settings,
  roster: Roster,
  onFlowsTurnedOn: () => Promise<void>,
  trust: Trust,
): Part {
  const shown: ShownListing = { hash: "" };
  return {
    "/settings": (argument: string, { say }: CommandCall): Promise<boolean> => {
      const given = splitWords(argument);
      return settingsHandler(given[0])({ settings, words: given, say, onFlowsTurnedOn });
    },
    "/trust": (argument: string, { say }: CommandCall): Promise<boolean> =>
      runTrustCommand({ trust, shown }, argument, say),
    "/agents": (argument: string, { say }: CommandCall): Promise<boolean> =>
      runAgentsCommand(roster, argument, say),
  };
}

export function settingsStatus(settings: Settings, spentToday: number): SettingsStatus {
  const row = (name: string, subagent: boolean): SettingsStatus["roles"][number] => {
    const { model, effort } = settings.role(name);
    return { name, subagent, reader: !subagent && !isCoderRole(name), model, effort };
  };
  return {
    roles: [
      ...ROLE_NAMES.map((role) => row(role, false)),
      ...CREW.map((member) => row(member.name, true)),
    ],
    readers: ["openai", "google", ...Object.keys(GOOGLE_MODELS).map((model) => `google/${model}`)],
    efforts: [...EFFORTS],
    cache: settings.cacheTtl(),
    flows: settings.flowsOn(),
    approval: settings.approval(),
    watchdog: settings.watchdog(),
    cost: settings.costLimit(),
    daily: settings.dailyLimit(),
    spentToday,
    parallel: settings.parallel(),
    remote: { on: settings.remote().on, origins: [...settings.remote().origins] },
  };
}
