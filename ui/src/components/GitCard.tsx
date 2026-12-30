import { type ReactNode, useState } from "react";
import type {
  GitHostStatus,
  GitProvider,
  GitRemoteView,
  GitStatus,
} from "../../../src/core/wire.ts";
import { HOSTS, shipsThrough } from "../git_hosts.ts";
import { type CardAction, TabStatus, useCard, useRun } from "../shared.tsx";
import CommandButton from "./CommandButton.tsx";
import FieldForm from "./FieldForm.tsx";
import GitConnect from "./GitConnect.tsx";
import { commandLine } from "../command_lines.ts";

type CardSectionProps = { data: GitStatus; commands: CardAction };

const mergeRequestWord = (data: GitStatus): string =>
  data.remote ? HOSTS[data.remote.provider].request : "request to merge";

function connectionSummary(connected: readonly GitHostStatus[]): string {
  if (connected.length === 0) return "not connected";
  return connected
    .map((host: GitHostStatus): string => `${HOSTS[host.provider].name} @${host.user}`)
    .join(", ");
}

export default function GitCard(): ReactNode {
  const { props, data, error, gone, loading, load } = useCard<GitStatus>("/api/git");
  const commands = useRun("/api/git", load);
  if (gone) return null;
  if (!data) {
    return (
      <details className="card" {...props}>
        <summary>
          <h3>Git hosting</h3>
        </summary>
        <TabStatus error={error} loading={loading} reply={commands.reply} />
      </details>
    );
  }
  const connected = data.hosts.filter((host: GitHostStatus): boolean => host.connected);
  return (
    <details className="card" {...props}>
      <summary>
        <h3>
          Git hosting <small>{connectionSummary(connected)}</small>
        </h3>
      </summary>
      <RepoLine data={data} />
      <Hosts data={data} commands={commands} reload={load} />
      {connected.length > 0 && <Shipping data={data} commands={commands} />}
      <TabStatus error={error} loading={false} reply={commands.reply} />
    </details>
  );
}

function shippingText(data: GitStatus, remote: GitRemoteView): string {
  const host = shipsThrough(data);
  const word = mergeRequestWord(data);
  if (!host) return `Connect ${HOSTS[remote.provider].name} to ship features here as ${word}s.`;
  if (!data.on) return "Shipping is off: features stay in the repo.";
  return `A feature you approve at the done gate is pushed to its own branch and opened as a ${word}, as @${host.user}.`;
}

function repoState(data: GitStatus): "none" | "ready" | "wait" {
  if (!data.remote) return "none";
  return shipsThrough(data) ? "ready" : "wait";
}

function RepoLine({ data }: { data: GitStatus }): ReactNode {
  const { remote } = data;
  return (
    <p className="git-repo" data-state={repoState(data)}>
      {!remote ? (
        <>
          This repo has no remote on GitHub or GitLab, so features stay in the repo and nothing is
          pushed.
        </>
      ) : (
        <>
          <code>{remote.projectPath}</code> on {HOSTS[remote.provider].name}
          <small>{shippingText(data, remote)}</small>
        </>
      )}
    </p>
  );
}

function shownPanel(data: GitStatus, opened: GitProvider | null | undefined): GitProvider | null {
  if (opened !== undefined) return opened;
  const provider = data.remote?.provider;
  const host = data.hosts.find((entry: GitHostStatus): boolean => entry.provider === provider);
  return host && !host.connected ? host.provider : null;
}

type HostsProps = CardSectionProps & { reload: () => void };

function Hosts({ data, commands, reload }: HostsProps): ReactNode {
  const [opened, setOpened] = useState<GitProvider | null | undefined>(undefined);
  const shown = shownPanel(data, opened);
  const closePanel = (): void => setOpened(null);
  const connectionDone = (): void => {
    closePanel();
    void reload();
  };
  return (
    <>
      <ul className="card-list">
        {data.hosts.map(
          (host: GitHostStatus): ReactNode => (
            <HostRow
              key={host.provider}
              host={host}
              isPanelShown={shown === host.provider}
              isRemote={data.remote?.provider === host.provider}
              commands={commands}
              onConnect={(): void => setOpened(host.provider)}
            />
          ),
        )}
      </ul>
      {data.hosts
        .filter((host: GitHostStatus): boolean => host.provider === shown)
        .map(
          (host: GitHostStatus): ReactNode => (
            <GitConnect
              key={host.provider}
              host={host}
              remote={data.remote}
              busy={!!commands.busy}
              done={connectionDone}
              cancel={opened === host.provider ? closePanel : null}
            />
          ),
        )}
    </>
  );
}

type HostRowProps = {
  host: GitHostStatus;
  isPanelShown: boolean;
  isRemote: boolean;
  commands: CardAction;
  onConnect: () => void;
};

function HostRow({ host, isPanelShown, isRemote, commands, onConnect }: HostRowProps): ReactNode {
  const name = HOSTS[host.provider].name;
  return (
    <li>
      <span>{name}</span>
      <small>
        {host.connected ? (
          <>
            as{" "}
            <a href={`${host.url}/${host.user}`} target="_blank" rel="noreferrer">
              @{host.user}
            </a>{" "}
            on {new URL(host.url).host}
          </>
        ) : (
          "not connected"
        )}
      </small>
      {host.error && <small className="git-error">{host.error}</small>}
      {!isPanelShown && (
        <div>
          {host.connected ? (
            <>
              <button type="button" disabled={!!commands.busy} onClick={onConnect}>
                New token
              </button>
              <CommandButton
                action={commands}
                command={commandLine("/git", "disconnect", host.provider)}
                commandKey={`disconnect ${host.provider}`}
                text="Disconnect"
                confirmText={`Disconnect ${name}? Its token is dropped; features stop shipping there.`}
              />
            </>
          ) : (
            <button
              type="button"
              className={isRemote ? "primary" : undefined}
              disabled={!!commands.busy}
              onClick={onConnect}
            >
              Connect
            </button>
          )}
        </div>
      )}
    </li>
  );
}

const INTERVAL_FIELDS: readonly { label: string; placeholder: string; type: "number" }[] = [
  { label: "Seconds between looks (10 to 3600)", placeholder: "Seconds", type: "number" },
];

function Shipping({ data, commands }: CardSectionProps): ReactNode {
  const { busy, run, label } = commands;
  const word = mergeRequestWord(data);
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={data.on}
          disabled={!!busy}
          onChange={(): void => void run(data.on ? "/git off" : "/git on", "on")}
        />
        Ship approved features as {word}s
      </label>
      <label>
        <input
          type="checkbox"
          checked={data.bot}
          disabled={!!busy || !data.on}
          onChange={(): void => void run(data.bot ? "/git bot off" : "/git bot on", "bot")}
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
        fields={[...INTERVAL_FIELDS]}
        submit={label("interval", "Set")}
        busy={!!busy}
        send={([seconds]: string[]): Promise<boolean> =>
          run(commandLine("/git", "interval", seconds), "interval")
        }
      >
        <CommandButton action={commands} command="/git poll" commandKey="poll" text="Look now" />
      </FieldForm>
    </>
  );
}
