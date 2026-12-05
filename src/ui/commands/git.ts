/** `/git`: the owner's git hosts, whether features ship to them, and the requests to merge that wait. Not on a company server nor in a terminal chat's own app. */

import type { GitConfig } from "../../core/git_config.ts";
import { isProvider } from "../../integrations/git_host.ts";
import type { Orchestrator } from "../../orchestrator/service.ts";
import { State } from "../../orchestrator/state.ts";
import { type Part, unavailableCommands, words } from "./part.ts";

const USAGE =
  "usage: /git [gitlab|github <token> [url] | disconnect <gitlab|github> | on | off | interval <seconds> | poll | retry <fid> | bot on|off]";

async function statusLines(git: GitConfig, orch: Orchestrator): Promise<string> {
  const st = git.status(await orch.shipping.remoteUrl(), orch.bot.on());
  const lines: string[] = [
    `git hosting: ${st.on ? "on" : "off"}, poll every ${st.poll_interval_s}s, bot ${st.bot ? "on" : "off"}`,
  ];
  for (const h of st.hosts) {
    const state = h.connected ? `connected as @${h.user} (${h.url})` : `not connected (${h.url})`;
    lines.push(`- ${h.provider}: ${state}${h.error ? ` [error: ${h.error}]` : ""}`);
  }
  lines.push(
    st.remote
      ? `remote: ${st.remote.provider} ${st.remote.project_path} (${st.remote.base_url})`
      : "remote: none detected",
  );
  const active = orch
    .features()
    .filter(
      (f) =>
        f.state === State.SHIPPING ||
        f.state === State.WAITING_MERGE ||
        f.state === State.SHIP_FAILED,
    );
  if (active.length > 0) {
    lines.push("active MR/PR features:");
    for (const f of active) {
      if (f.pr) {
        lines.push(`- ${f.id} (${f.state}): ${f.pr.ref} ${f.pr.url}`);
      } else {
        lines.push(`- ${f.id} (${f.state})${f.halted ? `: ${f.halted}` : ""}`);
      }
    }
  }
  return lines.join("\n");
}

export function gitCommands(git: GitConfig | null, orch: Orchestrator): Part {
  if (git === null) return unavailableCommands(["/git"]);
  return {
    "/git": async (arg, { say }) => {
      const [sub, ...rest] = words(arg);
      if (!sub) {
        return say(await statusLines(git, orch));
      }
      const provider = isProvider(sub) ? sub : null;
      if (provider !== null) {
        if (rest.length < 1 || rest.length > 2) {
          await say(`usage: /git ${provider} <token> [url]`);
          return false;
        }
        const [token, url] = rest;
        const saved = await git.connect(provider, token, url);
        return say(`${provider}: connected as @${saved.user} (${saved.url})`);
      }
      if (sub === "disconnect") {
        const target = isProvider(rest[0]) ? rest[0] : null;
        if (target === null) {
          await say("usage: /git disconnect <gitlab|github>");
          return false;
        }
        const removed = await git.disconnect(target);
        return say(removed ? `${target}: disconnected` : `${target}: not connected`);
      }
      if (sub === "on" || sub === "off") {
        await git.setHostingOn(sub === "on");
        return say(`git hosting: ${sub}`);
      }
      if (sub === "interval") {
        const secs = Number(rest[0]);
        if (!rest[0] || !Number.isInteger(secs)) {
          await say("usage: /git interval <seconds>");
          return false;
        }
        await git.setPollIntervalS(secs);
        return say(`git poll interval: ${secs}s`);
      }
      if (sub === "poll") {
        const updated = await orch.pollPRs({ force: true });
        return say(`git poll: ${updated} update(s)`);
      }
      if (sub === "retry") {
        const fid = rest[0];
        if (!fid) {
          await say("usage: /git retry <feature id>");
          return false;
        }
        await orch.retryShip(fid);
        return say(`retrying MR/PR for ${fid}`);
      }
      if (sub === "bot") {
        if (rest[0] !== "on" && rest[0] !== "off") {
          await say("usage: /git bot on|off");
          return false;
        }
        await orch.bot.setOn(rest[0] === "on");
        return say(
          rest[0] === "on"
            ? "git bot: on (it answers @luxebots in comments written from now on)"
            : "git bot: off",
        );
      }
      await say(USAGE);
      return false;
    },
  };
}
