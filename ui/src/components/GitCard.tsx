// The Git hosting card of the Connections tab: the repo's remote, the hosts, shipping and the repo bot.
import { useState } from "react";
import type { GitProvider, GitStatus } from "../../../src/core/wire.ts";
import { HOSTS, shipsThrough } from "../git_hosts.ts";
import { type CardAction, TabStatus, useCard, useRun } from "../shared.tsx";
import FieldForm from "./FieldForm.tsx";
import GitConnect from "./GitConnect.tsx";

type CardSectionProps = { data: GitStatus; ctl: CardAction };

/** What shipping asks of a repo's remote: its name for a merge request on its host. */
const mergeRequestWord = (data: GitStatus) =>
  data.remote ? HOSTS[data.remote.provider].request : "request to merge";

/** Git hosting: this repo's remote and whether features ship there, the hosts (no token ever comes back from GET
 *  /api/git), then, once one is connected, shipping, the repo bot and how often merges are looked for. The connect
 *  panel of the remote's host is open while that host is not connected; `open` is the one a button opened (null:
 *  the human closed it). Asked again only while the card is open. */
export default function GitCard() {
  const { props, data, error, gone, loading, load } = useCard<GitStatus>("/api/git");
  const ctl = useRun("/api/git", load);
  if (gone) return null;
  if (!data) {
    return (
      <details className="card" {...props}>
        <summary>
          <h3>Git hosting</h3>
        </summary>
        <TabStatus error={error} loading={loading} reply={ctl.reply} />
      </details>
    );
  }
  const connected = data.hosts.filter((h) => h.connected);
  return (
    <details className="card" {...props}>
      <summary>
        <h3>
          Git hosting{" "}
          <small>
            {connected.length > 0
              ? connected.map((h) => `${HOSTS[h.provider].name} @${h.user}`).join(", ")
              : "not connected"}
          </small>
        </h3>
      </summary>
      <RepoLine data={data} />
      <Hosts data={data} ctl={ctl} reload={load} />
      {connected.length > 0 && <Shipping data={data} ctl={ctl} />}
      <TabStatus error={error} loading={false} reply={ctl.reply} />
    </details>
  );
}

/** What the repo's remote is and whether features ship through it. */
function RepoLine({ data }: { data: GitStatus }) {
  const { remote } = data;
  const at = shipsThrough(data);
  const request = mergeRequestWord(data);
  const state = !remote ? "none" : at ? "ready" : "wait";
  return (
    <p className="git-repo" data-state={state}>
      {!remote ? (
        <>
          This repo has no remote on GitHub or GitLab, so features stay in the repo and nothing is
          pushed.
        </>
      ) : (
        <>
          <code>{remote.projectPath}</code> on {HOSTS[remote.provider].name}
          <small>
            {!at
              ? `Connect ${HOSTS[remote.provider].name} to ship features here as ${request}s.`
              : data.on
                ? `A feature you approve at the done gate is pushed to its own branch and opened as a ${request}, as @${at.user}.`
                : "Shipping is off: features stay in the repo."}
          </small>
        </>
      )}
    </p>
  );
}

/** The hosts, each with its Connect, New token and Disconnect, and the panel that connects the one that is open. */
function Hosts({ data, ctl, reload }: CardSectionProps & { reload: () => void }) {
  const { busy, run, label } = ctl;
  const { remote } = data;
  const [open, setOpen] = useState<GitProvider | null | undefined>(undefined);
  const remoteHost = remote ? data.hosts.find((h) => h.provider === remote.provider) : undefined;
  const shown =
    open !== undefined ? open : remoteHost && !remoteHost.connected ? remoteHost.provider : null;
  return (
    <>
      <ul className="card-list">
        {data.hosts.map((h) => (
          <li key={h.provider}>
            <span>{HOSTS[h.provider].name}</span>
            <small>
              {h.connected ? (
                <>
                  as{" "}
                  <a href={`${h.url}/${h.user}`} target="_blank" rel="noreferrer">
                    @{h.user}
                  </a>{" "}
                  on {new URL(h.url).host}
                </>
              ) : (
                "not connected"
              )}
            </small>
            {h.error && <small className="git-error">{h.error}</small>}
            {shown !== h.provider && (
              <div>
                {h.connected ? (
                  <>
                    <button type="button" disabled={!!busy} onClick={() => setOpen(h.provider)}>
                      New token
                    </button>
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={() =>
                        confirm(
                          `Disconnect ${HOSTS[h.provider].name}? Its token is dropped; features stop shipping there.`,
                        ) && run(`/git disconnect ${h.provider}`, `disconnect ${h.provider}`)
                      }
                    >
                      {label(`disconnect ${h.provider}`, "Disconnect")}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className={remote?.provider === h.provider ? "primary" : undefined}
                    disabled={!!busy}
                    onClick={() => setOpen(h.provider)}
                  >
                    Connect
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {data.hosts
        .filter((h) => h.provider === shown)
        .map((h) => (
          <GitConnect
            key={h.provider}
            host={h}
            remote={remote}
            busy={!!busy}
            done={() => {
              setOpen(null);
              void reload();
            }}
            cancel={open === h.provider ? () => setOpen(null) : null}
          />
        ))}
    </>
  );
}

/** Once a host is connected: whether features ship, the repo bot, and how often merges are looked for. */
function Shipping({ data, ctl }: CardSectionProps) {
  const { busy, run, label } = ctl;
  const request = mergeRequestWord(data);
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={data.on}
          disabled={!!busy}
          onChange={() => run(data.on ? "/git off" : "/git on", "on")}
        />
        Ship approved features as {request}s
      </label>
      <label>
        <input
          type="checkbox"
          checked={data.bot}
          disabled={!!busy || !data.on}
          onChange={() => run(data.bot ? "/git bot off" : "/git bot on", "bot")}
        />
        Answer @luxebots in this repo's issues and reviews
      </label>
      <p className="note">
        In an issue, <code>@luxebots</code> starts a feature; in a review of one of its own
        requests, a fix round. The bot acts as your token's account, answers only people who can
        write to the project, and every gate stays yours.
      </p>
      <p className="note">luxebots looks for merged requests every {data.pollIntervalS} s.</p>
      <FieldForm
        fields={[
          {
            label: "Seconds between looks (10 to 3600)",
            placeholder: "Seconds",
            type: "number",
          },
        ]}
        submit={label("interval", "Set")}
        busy={!!busy}
        send={([secs]) => run(`/git interval ${secs}`, "interval")}
      >
        <button type="button" disabled={!!busy} onClick={() => run("/git poll", "poll")}>
          {label("poll", "Look now")}
        </button>
      </FieldForm>
    </>
  );
}
