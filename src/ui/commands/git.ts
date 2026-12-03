/** /git: GitLab/GitHub MR/PR shipping, host credentials, and merge polling. Null on company server and light TUI app. */

import type { GitConfig } from "../../core/git_config.ts";
import type { GitProvider } from "../../core/wire.ts";
import type { Orchestrator } from "../../orchestrator/service.ts";
import { State } from "../../orchestrator/state.ts";
import * as checks from "../../repo/checks.ts";
import { remoteUrl } from "../../repo/worktree.ts";
import { type Part, unavailableCommands, words } from "./part.ts";

const USAGE =
  "usage: /git [gitlab|github <token> [url] | disconnect <gitlab|github> | on | off | interval <seconds> | poll | retry <fid>]";

function asProvider(word: string | undefined): GitProvider | null {
  return word === "gitlab" || word === "github" ? word : null;
}

async function statusLines(
  git: GitConfig,
  orch: Orchestrator,
  repo: string | null,
): Promise<string> {
  const remoteName = repo ? (checks.loadOrNone(repo)?.git?.remote ?? "origin") : "origin";
  const url = repo ? await remoteUrl(repo, remoteName) : null;
  const st = git.status(url);
  const lines: string[] = [
    `git hosting: ${st.on ? "on" : "off"}, poll every ${st.poll_interval_s}s`,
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
        const ref = f.pr.provider === "gitlab" ? `!${f.pr.number}` : `#${f.pr.number}`;
        lines.push(`- ${f.id} (${f.state}): ${ref} ${f.pr.url}`);
      } else {
        lines.push(`- ${f.id} (${f.state})${f.halted ? `: ${f.halted}` : ""}`);
      }
    }
  }
  return lines.join("\n");
}

export function gitCommands(git: GitConfig | null, orch: Orchestrator, repo: string | null): Part {
  if (git === null) return unavailableCommands(["/git"]);
  return {
    "/git": async (arg, { say }) => {
      const [sub, ...rest] = words(arg);
      if (!sub) {
        return say(await statusLines(git, orch, repo));
      }
      const provider = asProvider(sub);
      if (provider !== null) {
        if (rest.length < 1 || rest.length > 2) {
          return say(`usage: /git ${provider} <token> [url]`);
        }
        const [token, url] = rest;
        const saved = await git.connect(provider, token, url);
        return say(`${provider}: connected as @${saved.user} (${saved.url})`);
      }
      if (sub === "disconnect") {
        const target = asProvider(rest[0]);
        if (target === null) return say("usage: /git disconnect <gitlab|github>");
        const removed = git.disconnect(target);
        return say(removed ? `${target}: disconnected` : `${target}: not connected`);
      }
      if (sub === "on" || sub === "off") {
        git.setOn(sub === "on");
        return say(`git hosting: ${sub}`);
      }
      if (sub === "interval") {
        const secs = Number(rest[0]);
        if (!rest[0] || !Number.isInteger(secs)) {
          return say("usage: /git interval <seconds>");
        }
        git.setPollIntervalS(secs);
        return say(`git poll interval: ${secs}s`);
      }
      if (sub === "poll") {
        const updated = await orch.pollPRs(true);
        return say(`git poll: ${updated} update(s)`);
      }
      if (sub === "retry") {
        const fid = rest[0];
        if (!fid) return say("usage: /git retry <feature id>");
        return say(await orch.retryShip(fid));
      }
      return say(USAGE);
    },
  };
}
