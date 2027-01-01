/** `/mobile`: paired mobile devices, public HTTPS URL, and 5-minute single-use QR pairing. */
import { hostname } from "node:os";
import { type MobileDevices, MobilePairError, validPublicUrl } from "../../core/mobile.ts";
import type { RemotePolicy } from "../http.ts";
import { type Part, unavailableCommands, words } from "./part.ts";

const USAGE =
  "usage: /mobile [url <https://...>|clear | pair [origin] | revoke <id> | rename <id> <name>]";

function formatStatus(mobile: MobileDevices): string {
  const st = mobile.status();
  const lines = [`mobile public URL: ${st.public_url ?? "(not set)"}`];
  if (st.pairing_active && st.pairing_expires_at !== null) {
    const secs = Math.max(0, Math.ceil((st.pairing_expires_at - Date.now()) / 1000));
    lines.push(`pairing ticket: active (${secs}s left)`);
  }
  if (st.devices.length === 0) {
    lines.push("paired devices: none");
  } else {
    lines.push(`paired devices (${st.devices.length}):`);
    for (const d of st.devices) {
      const seen =
        d.last_seen_at === null
          ? "never seen"
          : `last seen ${new Date(d.last_seen_at).toISOString()}`;
      lines.push(`- ${d.id}: ${d.name} (code ${d.sas}, ${seen})`);
    }
  }
  return lines.join("\n");
}

/** Resolves a concrete non-wildcard mobile web origin from an explicit value or remote policy. */
export function resolveMobileOrigin(
  explicit: string | undefined,
  origins: readonly string[],
): string | null {
  const candidate =
    explicit !== undefined && explicit.trim() !== ""
      ? explicit.trim()
      : origins.find((o) => o !== "*");
  if (candidate === undefined) return null;
  return validPublicUrl(candidate);
}

export function mobileCommands(
  mobile: MobileDevices | null,
  remotePolicy?: RemotePolicy,
  host?: string,
): Part {
  if (mobile === null) return unavailableCommands(["/mobile"]);
  const policy = remotePolicy ?? (() => ({ on: false, origins: [] }));
  const hostName = host ?? hostname();

  return {
    "/mobile": async (arg, { say }) => {
      const [sub, ...rest] = words(arg);
      if (sub === undefined) {
        return say(formatStatus(mobile));
      }
      if (sub === "url") {
        if (rest.length !== 1) {
          await say("usage: /mobile url <https://...> | clear");
          return false;
        }
        if (rest[0] === "clear" || rest[0] === "off") {
          mobile.setPublicUrl(null);
          return say("mobile public URL cleared");
        }
        try {
          const saved = mobile.setPublicUrl(rest[0]);
          return say(`mobile public URL: ${saved}`);
        } catch (e) {
          if (e instanceof MobilePairError) {
            await say(e.message);
            return false;
          }
          throw e;
        }
      }
      if (sub === "pair") {
        if (rest.length > 1) {
          await say("usage: /mobile pair [origin]");
          return false;
        }
        const current = policy();
        if (!current.on) {
          await say("enable remote access first: /settings remote on <mobile-origin>");
          return false;
        }
        const origin = resolveMobileOrigin(rest[0], current.origins);
        if (origin === null) {
          await say(
            "configure a concrete mobile web origin (https://... or loopback, not *) via /settings remote on <origin> or /mobile pair <origin>",
          );
          return false;
        }
        try {
          const started = await mobile.startPairing(origin, hostName);
          return say(
            `pairing ticket ${started.ticket_id} (expires in 5 minutes): ${started.pair_url}`,
          );
        } catch (e) {
          if (e instanceof MobilePairError) {
            await say(e.message);
            return false;
          }
          throw e;
        }
      }
      if (sub === "revoke") {
        if (rest.length !== 1) {
          await say("usage: /mobile revoke <id>");
          return false;
        }
        const ok = mobile.revoke(rest[0]);
        if (!ok) {
          await say(`no paired device ${rest[0]}`);
          return false;
        }
        return say(`revoked device ${rest[0]}`);
      }
      if (sub === "rename") {
        if (rest.length < 2) {
          await say("usage: /mobile rename <id> <name>");
          return false;
        }
        const [id, ...parts] = rest;
        const nextName = parts.join(" ").trim();
        try {
          const ok = mobile.rename(id, nextName);
          if (!ok) {
            await say(`no paired device ${id}`);
            return false;
          }
          return say(`renamed device ${id} to ${nextName}`);
        } catch (e) {
          if (e instanceof MobilePairError) {
            await say(e.message);
            return false;
          }
          throw e;
        }
      }
      await say(USAGE);
      return false;
    },
  };
}
