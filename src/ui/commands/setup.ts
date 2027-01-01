/** /settings /agents /trust: which model each role runs on, the custom agents, and whether the repo's own files count. */
import { CREW } from "../../agents/lobby_agents.ts";
import type { Roster } from "../../agents/roster.ts";
import { GOOGLE_MODELS, isGoogle } from "../../brains/antigravity.ts";
import { isOpenAI } from "../../brains/codex.ts";
import {
  ALIASES,
  APPROVALS,
  asApproval,
  asEffort,
  asTtl,
  CODER_ROLES,
  EFFORTS,
  Role,
} from "../../core/domain.ts";
import {
  APPROVAL_NOTE,
  PARALLEL,
  type Settings,
  validRemoteOrigin,
  WATCHDOG_MODEL,
} from "../../core/settings.ts";
import type { SettingsStatus } from "../../core/wire.ts";
import { DEFAULT_LIMITS } from "../../orchestrator/state.ts";
import type { Trust } from "../../repo/trust.ts";
import { type Part, partition, type Say, words } from "./part.ts";

const REMOTE_USAGE =
  "usage: /settings remote on <origin...> | off " +
  "(allow mobile web origins: https://..., http://localhost[:port], http://127.0.0.1[:port], http://[::1][:port], or *)";

/** /settings | /settings <role> <model> [effort] | /settings <role> default */
async function settingsCmd(
  s: Settings,
  parts: string[],
  say: Say,
  flowsOn: () => Promise<void>,
): Promise<undefined | false> {
  const roles: string[] = Object.values(Role);
  if (parts.length === 0) {
    await say(s.describe());
  } else if (parts[0] === "cache") {
    const arg = parts.length > 1 ? parts[1] : "";
    const ttl = asTtl(arg);
    if (ttl === null && arg !== "default") {
      await say("usage: /settings cache 1h | 5m | default (Claude Code's own choice)");
    } else {
      s.setCacheTtl(ttl);
      await say(s.describe());
    }
  } else if (parts[0] === "flows") {
    const arg = parts[1] ?? "";
    if (arg !== "on" && arg !== "off") {
      await say("usage: /settings flows on | off (the gated feature flow; off by default)");
    } else {
      const was = s.flowsOn();
      s.setFlows(arg === "on");
      if (!was && arg === "on") await flowsOn(); // cut-off features go on without a restart
      await say(s.describe());
    }
  } else if (parts[0] === "approval") {
    const mode = asApproval(parts[1]);
    if (mode === null) {
      await say(
        `usage: /settings approval ${APPROVALS.join(" | ")} (which tool calls of the developer ` +
          `wait for you; now ${s.approval()})`,
      );
    } else {
      s.setApproval(mode);
      await say(`approval: ${mode}: ${APPROVAL_NOTE[mode]}`);
    }
  } else if (parts[0] === "watchdog") {
    const arg = parts[1] ?? "";
    if (arg !== "on" && arg !== "off") {
      await say(
        "usage: /settings watchdog on [model] | off (a cheap reviewer reads the developer's " +
          `turn as it runs and steers it; off by default, ${WATCHDOG_MODEL} unless a model is named)`,
      );
    } else {
      const named = parts[2]?.replace(/^anthropic\//, "");
      s.setWatchdog(arg === "off" ? null : (named ?? s.watchdog() ?? WATCHDOG_MODEL));
      await say(s.describe());
    }
  } else if (parts[0] === "cost") {
    const arg = parts[1] ?? "";
    const usd = /^\$?(\d+(?:\.\d+)?)$/.exec(arg);
    if (arg !== "default" && !(Number(usd?.[1]) > 0)) {
      await say(
        "usage: /settings cost <usd> | default (a feature that costs more halts, and /retry lets" +
          ` it spend that much again; default ${DEFAULT_LIMITS.max_cost_usd} USD)`,
      );
    } else {
      s.setCostLimit(usd ? Number(usd[1]) : null);
      await say(`${s.describe()}\n(for features started or retried from now on)`);
    }
  } else if (parts[0] === "daily") {
    const arg = parts[1] ?? "";
    const usd = /^\$?(\d+(?:\.\d+)?)$/.exec(arg);
    if (arg !== "off" && !(Number(usd?.[1]) > 0)) {
      await say(
        "usage: /settings daily <usd> | off (what all agents together may cost in a day: over it" +
          " features wait until tomorrow and chats are told so; off by default)",
      );
    } else {
      s.setDailyLimit(usd ? Number(usd[1]) : null);
      await say(s.describe());
    }
  } else if (parts[0] === "parallel") {
    const arg = parts[1] ?? "";
    if (arg !== "default" && !/^[1-9]\d?$/.test(arg)) {
      await say(
        "usage: /settings parallel <1-99> | default (how many agents work at once, over every project:" +
          " a feature's wait their turn, a chat takes a place but never waits for one;" +
          ` default ${PARALLEL}, no limit on a company server)`,
      );
    } else {
      s.setParallel(arg === "default" ? null : Number(arg));
      await say(s.describe());
    }
  } else if (parts[0] === "remote") {
    const arg = parts[1] ?? "";
    if (arg === "off") {
      s.setRemote(false);
      await say(s.describe());
    } else if (arg === "on") {
      const raw = parts.slice(2);
      const origins: string[] = [];
      const bad: string[] = [];
      for (const item of raw) {
        const valid = validRemoteOrigin(item);
        if (valid === null) bad.push(item);
        else origins.push(valid);
      }
      if (raw.length === 0 || bad.length > 0) {
        await say(
          bad.length > 0 ? `${REMOTE_USAGE} (invalid origin: ${bad.join(", ")})` : REMOTE_USAGE,
        );
        return false;
      }
      s.setRemote(true, origins);
      await say(s.describe());
    } else {
      await say(REMOTE_USAGE);
      return false;
    }
  } else if (!roles.includes(parts[0]) && !CREW.some((c) => c.name === parts[0])) {
    const crew = CREW.map((c) => c.name).join(", ");
    await say(`unknown role ${parts[0]}; roles: ${roles.join(", ")}; subagents: ${crew}`);
  } else if (parts.length === 1 || parts[1] === "default") {
    s.set(parts[0], null);
    await say(`${parts[0]}: back to the composer's model`);
  } else if (parts.length > 2 && asEffort(parts[2]) === null) {
    await say(`effort must be one of ${EFFORTS.join(", ")}`);
  } else if (
    (isOpenAI(parts[1]) || isGoogle(parts[1])) &&
    (CODER_ROLES.has(parts[0] as Role) || !roles.includes(parts[0]))
  ) {
    const readers = roles.filter((r) => !CODER_ROLES.has(r as Role)).join(", ");
    const provider = parts[1].split("/")[0];
    await say(`${provider} only reads here, it never writes: one of ${readers}`);
  } else {
    // `anthropic/<model>` is the main provider's model by its provider's name
    const model = parts[1].startsWith("anthropic/")
      ? parts[1].slice("anthropic/".length)
      : parts[1];
    s.set(parts[0], model, asEffort(parts[2]));
    await say(s.describe());
  }
}

/** /trust | /trust on | /trust off */
async function trustCmd(trust: Trust, arg: string, say: Say): Promise<void> {
  if (arg === "on" || arg === "off") {
    trust.set(arg === "on");
    return say(
      arg === "on"
        ? "trusted: this folder's CLAUDE.md, .claude/ and checks count from the next turn, and what executes is asked about as /settings approval says"
        : "not trusted: this folder's CLAUDE.md, .claude/ and checks are left out, and what executes waits for your OK",
    );
  }
  if (arg !== "") return say("usage: /trust [on | off]");
  const holds = trust.holds().map((h) => `- ${h}`);
  const state = trust.on
    ? "this folder is trusted: what it holds counts (`/trust off` takes that back)."
    : "this folder is not trusted: what it holds is left out, and what executes waits for your OK. `/trust on` once you have read it.";
  const why = trust.on ? trust.why() : null; // trusted, but its checks file changed since
  await say(
    [
      state,
      ...(why !== null ? [`Its checks do not run: ${why}.`] : []),
      holds.length > 0
        ? `It holds:\n${holds.join("\n")}`
        : "It holds nothing an agent would read or run.",
    ].join("\n"),
  );
}

export function setupCommands(
  settings: Settings,
  roster: Roster,
  flowsOn: () => Promise<void>,
  trust: Trust,
): Part {
  return {
    "/settings": (arg, { say }) => settingsCmd(settings, words(arg), say, flowsOn),
    "/trust": (arg, { say }) => trustCmd(trust, arg, say),
    "/agents": async (arg, { say }) => {
      const [sub, role] = partition(arg);
      if (sub === "copy") {
        const dst = roster.copyTemplate(role.trim());
        return say(`copied to ${dst}: edit SOUL.md / BEHAVIOR.md there; it is live now`);
      }
      return say(roster.describe());
    },
  };
}

/** What the Models tab shows: every role and subagent with its override, the choices, and what the day has cost (`spent_today`). */
export function settingsStatus(s: Settings, spent_today: number): SettingsStatus {
  const row = (name: string, subagent: boolean) => {
    const { model, effort } = s.role(name);
    return { name, subagent, reader: !subagent && !CODER_ROLES.has(name as Role), model, effort };
  };
  const remote = s.remote();
  return {
    roles: [
      ...Object.values(Role).map((r) => row(r, false)),
      ...CREW.map((c) => row(c.name, true)),
    ],
    models: Object.values(ALIASES),
    readers: ["openai", "google", ...Object.keys(GOOGLE_MODELS).map((m) => `google/${m}`)],
    efforts: [...EFFORTS],
    cache: s.cacheTtl(),
    flows: s.flowsOn(),
    approval: s.approval(),
    watchdog: s.watchdog(),
    cost: s.costLimit(),
    daily: s.dailyLimit(),
    spent_today,
    parallel: s.parallel(),
    remote: { on: remote.on, origins: [...remote.origins] },
  };
}
