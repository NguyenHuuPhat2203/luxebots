/** /settings /agents: which model each role runs on, and the custom agents. */
import { CREW } from "../../agents/agents.ts";
import type { Roster } from "../../agents/roster.ts";
import { isCodex } from "../../brains/codex.ts";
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
import { APPROVAL_NOTE, type Settings } from "../../core/settings.ts";
import type { SettingsStatus } from "../../core/wire.ts";
import { type Part, partition, type Say, words } from "./part.ts";

/** /settings | /settings <role> <model> [effort] | /settings <role> default */
async function settingsCmd(
  s: Settings,
  parts: string[],
  say: Say,
  flowsOn: () => Promise<void>,
): Promise<void> {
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
  } else if (!roles.includes(parts[0]) && !CREW.some((c) => c.name === parts[0])) {
    const crew = CREW.map((c) => c.name).join(", ");
    await say(`unknown role ${parts[0]}; roles: ${roles.join(", ")}; subagents: ${crew}`);
  } else if (parts.length === 1 || parts[1] === "default") {
    s.set(parts[0], null);
    await say(`${parts[0]}: back to the composer's model`);
  } else if (parts.length > 2 && asEffort(parts[2]) === null) {
    await say(`effort must be one of ${EFFORTS.join(", ")}`);
  } else if (
    isCodex(parts[1]) &&
    (CODER_ROLES.has(parts[0] as Role) || !roles.includes(parts[0]))
  ) {
    const readers = roles.filter((r) => !CODER_ROLES.has(r as Role)).join(", ");
    await say(`codex only reads here, it never writes: one of ${readers}`);
  } else {
    s.set(parts[0], parts[1], asEffort(parts[2]));
    await say(s.describe());
  }
}

export function setupCommands(
  settings: Settings,
  roster: Roster,
  flowsOn: () => Promise<void>,
): Part {
  return {
    "/settings": (arg, { say }) => settingsCmd(settings, words(arg), say, flowsOn),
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

/** What the Models tab shows: every role and subagent with its override, and the choices. */
export function settingsStatus(s: Settings): SettingsStatus {
  const row = (name: string, subagent: boolean) => {
    const { model, effort } = s.role(name);
    return { name, subagent, codex: !subagent && !CODER_ROLES.has(name as Role), model, effort };
  };
  return {
    roles: [
      ...Object.values(Role).map((r) => row(r, false)),
      ...CREW.map((c) => row(c.name, true)),
    ],
    models: Object.values(ALIASES),
    efforts: [...EFFORTS],
    cache: s.cacheTtl(),
    flows: s.flowsOn(),
    approval: s.approval(),
  };
}
