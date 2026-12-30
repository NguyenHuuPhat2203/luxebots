import type { GitConfig } from "../../core/git_config.ts";
import type { GitStatus } from "../../core/wire.ts";
import { isProvider } from "../../integrations/git_contract.ts";
import type { Orchestrator } from "../../orchestrator/orchestrator.ts";
import { type Feature, State } from "../../orchestrator/state.ts";
import {
  type CommandCall,
  type Part,
  refuse,
  reply,
  type Say,
  splitWords,
  unavailableCommands,
} from "./part.ts";

interface GitRequest {
  readonly git: GitConfig;
  readonly orch: Orchestrator;
  readonly rest: readonly string[];
  readonly say: Say;
}

type GitHandler = (request: GitRequest) => Promise<boolean>;

const USAGE: string =
  "usage: /git [gitlab|github <token> [url] | disconnect <gitlab|github> | on | off | interval <seconds> | poll | bot on|off]";

const SHIPPING_STATES: readonly State[] = [State.SHIPPING, State.WAITING_MERGE, State.SHIP_FAILED];

function hostLine(host: GitStatus["hosts"][number]): string {
  const state = host.connected
    ? `connected as @${host.user} (${host.url})`
    : `not connected (${host.url})`;
  return `- ${host.provider}: ${state}${host.error ? ` [error: ${host.error}]` : ""}`;
}

function featureLine(feature: Readonly<Feature>): string {
  if (feature.mergeRequest)
    return `- ${feature.id} (${feature.state}): ${feature.mergeRequest.ref} ${feature.mergeRequest.url}`;
  return `- ${feature.id} (${feature.state})${feature.stopReason ? `: ${feature.stopReason}` : ""}`;
}

async function statusLines(git: GitConfig, orch: Orchestrator): Promise<string> {
  const status = git.status({ remoteUrl: await orch.shipping.remoteUrl(), botOn: orch.bot.isOn() });
  const remote = status.remote
    ? `remote: ${status.remote.provider} ${status.remote.projectPath} (${status.remote.baseUrl})`
    : "remote: none detected";
  const lines: string[] = [
    `git hosting: ${status.on ? "on" : "off"}, poll every ${status.pollIntervalS}s, bot ${status.bot ? "on" : "off"}`,
    ...status.hosts.map(hostLine),
    remote,
  ];
  const active = orch.features().filter((feature) => SHIPPING_STATES.includes(feature.state));
  if (active.length > 0) lines.push("active MR/PR features:", ...active.map(featureLine));
  return lines.join("\n");
}

async function connectHost(provider: string, { git, rest, say }: GitRequest): Promise<boolean> {
  if (!isProvider(provider) || rest.length < 1 || rest.length > 2)
    return refuse(say, `usage: /git ${provider} <token> [url]`);
  const [token, url] = rest;
  const saved = await git.connect(provider, token, url);
  return reply(say, `${provider}: connected as @${saved.user} (${saved.url})`);
}

async function disconnectHost({ git, rest: [name], say }: GitRequest): Promise<boolean> {
  if (!isProvider(name)) return refuse(say, "usage: /git disconnect <gitlab|github>");
  return (await git.disconnect(name))
    ? reply(say, `${name}: disconnected`)
    : refuse(say, `${name}: not connected`);
}

function switchHosting(isOn: boolean): GitHandler {
  return async ({ git, say }: GitRequest): Promise<boolean> => {
    await git.setHostingOn(isOn);
    return reply(say, `git hosting: ${isOn ? "on" : "off"}`);
  };
}

async function setPollInterval({ git, rest: [given], say }: GitRequest): Promise<boolean> {
  const seconds = Number(given);
  if (!given || !Number.isInteger(seconds)) return refuse(say, "usage: /git interval <seconds>");
  await git.setPollIntervalS(seconds);
  return reply(say, `git poll interval: ${seconds}s`);
}

async function pollNow({ orch, say }: GitRequest): Promise<boolean> {
  const updated = await orch.pollPRs({ force: true });
  return reply(say, `git poll: ${updated} update(s)`);
}

async function switchBot({ orch, rest: [state], say }: GitRequest): Promise<boolean> {
  if (state !== "on" && state !== "off") return refuse(say, "usage: /git bot on|off");
  await orch.bot.setOn(state === "on");
  return reply(
    say,
    state === "on"
      ? "git bot: on (it answers @luxebots in comments written from now on)"
      : "git bot: off",
  );
}

const GIT_HANDLERS: Readonly<Record<string, GitHandler>> = {
  disconnect: disconnectHost,
  on: switchHosting(true),
  off: switchHosting(false),
  interval: setPollInterval,
  poll: pollNow,
  bot: switchBot,
};

async function runGitCommand(
  git: GitConfig,
  orch: Orchestrator,
  argument: string,
  say: Say,
): Promise<boolean> {
  const [verb, ...rest] = splitWords(argument);
  if (!verb) return reply(say, await statusLines(git, orch));
  const request: GitRequest = { git, orch, rest, say };
  if (isProvider(verb)) return connectHost(verb, request);
  if (!Object.hasOwn(GIT_HANDLERS, verb)) return refuse(say, USAGE);
  return GIT_HANDLERS[verb](request);
}

export function gitCommands(git: GitConfig | null, orch: Orchestrator): Part {
  if (git === null) return unavailableCommands(["/git"]);
  return {
    "/git": (argument: string, { say }: CommandCall): Promise<boolean> =>
      runGitCommand(git, orch, argument, say),
  };
}
