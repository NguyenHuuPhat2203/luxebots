import { hostname } from "node:os";
import { type MobileDevices, MobilePairError, validPublicUrl } from "../../core/mobile.ts";
import type { MobileStatus } from "../../core/wire.ts";
import type { RemotePolicy } from "../http.ts";
import {
  type CommandCall,
  type Part,
  refuse,
  reply,
  type Say,
  splitWords,
  unavailableCommands,
} from "./part.ts";

const USAGE: string =
  "usage: /mobile [url <https://...>|clear | pair [origin] | revoke <id> | rename <id> <name>]";

const MS_PER_SECOND: number = 1000;

function formatDeviceLine(device: MobileStatus["devices"][number]): string {
  const seen: string =
    device.last_seen_at === null
      ? "never seen"
      : `last seen ${new Date(device.last_seen_at).toISOString()}`;
  return `- ${device.id}: ${device.name} (code ${device.sas}, ${seen})`;
}

function formatStatus(mobile: MobileDevices): string {
  const status: MobileStatus = mobile.status();
  const lines: string[] = [`mobile public URL: ${status.public_url ?? "(not set)"}`];
  if (status.pairing_active && status.pairing_expires_at !== null) {
    const seconds: number = Math.max(
      0,
      Math.ceil((status.pairing_expires_at - Date.now()) / MS_PER_SECOND),
    );
    lines.push(`pairing ticket: active (${seconds}s left)`);
  }
  if (status.devices.length === 0) {
    lines.push("paired devices: none");
  } else {
    lines.push(`paired devices (${status.devices.length}):`);
    for (const device of status.devices) lines.push(formatDeviceLine(device));
  }
  return lines.join("\n");
}

export function resolveMobileOrigin(
  explicit: string | undefined,
  origins: readonly string[],
): string | null {
  const candidate: string | undefined =
    explicit !== undefined && explicit.trim() !== ""
      ? explicit.trim()
      : origins.find((origin) => origin !== "*");
  return candidate === undefined ? null : validPublicUrl(candidate);
}

async function handleUrl(
  mobile: MobileDevices,
  rest: readonly string[],
  say: Say,
): Promise<boolean> {
  if (rest.length !== 1) return refuse(say, "usage: /mobile url <https://...> | clear");
  if (rest[0] === "clear" || rest[0] === "off") {
    mobile.setPublicUrl(null);
    return reply(say, "mobile public URL cleared");
  }
  try {
    return await reply(say, `mobile public URL: ${mobile.setPublicUrl(rest[0])}`);
  } catch (error) {
    if (error instanceof MobilePairError) return refuse(say, error.message);
    throw error;
  }
}

async function handlePair(
  mobile: MobileDevices,
  policy: RemotePolicy,
  hostName: string,
  rest: readonly string[],
  say: Say,
): Promise<boolean> {
  if (rest.length > 1) return refuse(say, "usage: /mobile pair [origin]");
  const current = policy();
  if (!current.on) {
    return refuse(say, "enable remote access first: /settings remote on <mobile-origin>");
  }
  const origin: string | null = resolveMobileOrigin(rest[0], current.origins);
  if (origin === null) {
    return refuse(
      say,
      "configure a concrete mobile web origin (https://... or loopback, not *) via /settings remote on <origin> or /mobile pair <origin>",
    );
  }
  try {
    const started = await mobile.startPairing(origin, hostName);
    return await reply(
      say,
      `pairing ticket ${started.ticket_id} (expires in 5 minutes): ${started.pair_url}`,
    );
  } catch (error) {
    if (error instanceof MobilePairError) return refuse(say, error.message);
    throw error;
  }
}

function handleRevoke(mobile: MobileDevices, rest: readonly string[], say: Say): Promise<boolean> {
  if (rest.length !== 1) return refuse(say, "usage: /mobile revoke <id>");
  if (!mobile.revoke(rest[0])) return refuse(say, `no paired device ${rest[0]}`);
  return reply(say, `revoked device ${rest[0]}`);
}

async function handleRename(
  mobile: MobileDevices,
  rest: readonly string[],
  say: Say,
): Promise<boolean> {
  if (rest.length < 2) return refuse(say, "usage: /mobile rename <id> <name>");
  const [id, ...parts] = rest;
  const nextName: string = parts.join(" ").trim();
  try {
    if (!mobile.rename(id, nextName)) return refuse(say, `no paired device ${id}`);
    return await reply(say, `renamed device ${id} to ${nextName}`);
  } catch (error) {
    if (error instanceof MobilePairError) return refuse(say, error.message);
    throw error;
  }
}

const REMOTE_OFF: RemotePolicy = () => ({ on: false, origins: [] });

export function mobileCommands(
  mobile: MobileDevices | null,
  remotePolicy?: RemotePolicy,
  host?: string,
): Part {
  if (mobile === null) return unavailableCommands(["/mobile"]);
  const policy: RemotePolicy = remotePolicy ?? REMOTE_OFF;
  const hostName: string = host ?? hostname();

  return {
    "/mobile": async (argument: string, { say }: CommandCall): Promise<boolean> => {
      const [subcommand, ...rest] = splitWords(argument);
      if (subcommand === undefined) return reply(say, formatStatus(mobile));
      if (subcommand === "url") return handleUrl(mobile, rest, say);
      if (subcommand === "pair") return handlePair(mobile, policy, hostName, rest, say);
      if (subcommand === "revoke") return handleRevoke(mobile, rest, say);
      if (subcommand === "rename") return handleRename(mobile, rest, say);
      return refuse(say, USAGE);
    },
  };
}
