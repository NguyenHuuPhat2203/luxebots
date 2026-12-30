import type { ChangeEvent, ReactNode } from "react";
import type { BotStatus } from "../../../src/core/wire.ts";
import {
  CARD_POLL_MS,
  type CardAction,
  type CardProps,
  TabStatus,
  timeAgo,
  useOpen,
  usePoll,
  useRun,
} from "../shared.tsx";
import FieldForm from "./FieldForm.tsx";

type AppGuide = {
  steps: Readonly<Record<string, ReactNode>>;
  reach?: string;
  serverReach?: string;
  token?: { label: string; placeholder: string };
};

const APP_GUIDES: Readonly<Record<string, AppGuide>> = {
  telegram: {
    steps: {
      newBot: (
        <>
          Open{" "}
          <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">
            @BotFather
          </a>{" "}
          in Telegram and send <code>/newbot</code>.
        </>
      ),
      pasteToken: <>Copy the token it gives you and paste it below.</>,
    },
  },
  discord: {
    steps: {
      newApplication: (
        <>
          Open the{" "}
          <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">
            Developer Portal
          </a>{" "}
          and make a New Application.
        </>
      ),
      resetToken: (
        <>
          Bot, then Reset Token: copy it and paste it below. Turn on Message Content Intent there
          too, so a thread goes on without a mention. No Interactions Endpoint URL is needed.
        </>
      ),
    },
    reach:
      ": invite it, then message it. Mentioned in a server channel it answers in a thread, reading only; in a channel added with /discord channel add <id> it writes code for the people you allowed.",
  },
  slack: {
    steps: {
      createApp: (
        <>
          Open{" "}
          <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">
            Your Apps
          </a>
          , Create New App, From a manifest, and paste <code>docs/slack-app-manifest.json</code> of
          luxebots. Install the app to your workspace.
        </>
      ),
      appToken: (
        <>
          Basic Information, App-Level Tokens: generate one with the <code>connections:write</code>{" "}
          scope and copy it (<code>xapp-…</code>).
        </>
      ),
      botToken: (
        <>
          Install App: copy the Bot User OAuth Token (<code>xoxb-…</code>). Paste both below, with a
          space between.
        </>
      ),
    },
    reach:
      ". Find the bot under Apps in Slack and message it (commands go through /lux). In a channel, anyone may @mention it (read-only thread); in a channel opened with /slack channel add <channel id>, allowed users have code written.",
    serverReach:
      ". Find the bot under Apps in Slack: once an admin has mapped you to a server user, message it in its Messages tab (commands go through /lux).",
    token: { label: "Slack app-level and bot tokens", placeholder: "xapp-… xoxb-…" },
  },
};
const GENERIC_GUIDE: AppGuide = {
  steps: { makeBot: <>Make a bot in the app, copy its token and paste it below.</> },
};

type ConnectedBot = { bot: BotStatus; command: CardAction };

type AppCardProps = { bot: BotStatus; reload: () => void };

export default function AppCard({ bot, reload }: AppCardProps): ReactNode {
  const guide = APP_GUIDES[bot.app] ?? GENERIC_GUIDE;
  const command = useRun(`/api/connections/${bot.app}`, reload);
  const card = useOpen();
  usePoll(reload, card.open && bot.connected ? CARD_POLL_MS : 0);
  if (!bot.connected)
    return <ConnectApp bot={bot} guide={guide} command={command} card={card.props} />;
  const connected: ConnectedBot = { bot, command };
  return bot.users !== undefined ? (
    <ServerApp
      connected={connected}
      users={bot.users}
      reach={guide.serverReach ?? guide.reach}
      card={card.props}
    />
  ) : (
    <PersonalApp connected={connected} reach={guide.reach} card={card.props} />
  );
}

type ConnectAppProps = {
  bot: BotStatus;
  guide: AppGuide;
  command: CardAction;
  card: CardProps;
};

function ConnectApp({ bot, guide, command, card }: ConnectAppProps): ReactNode {
  return (
    <details className="card" {...card}>
      <summary>
        <h3>
          {bot.label} <small>not connected</small>
        </h3>
      </summary>
      <ol>
        {Object.entries(guide.steps).map(([name, step]) => (
          <li key={name}>{step}</li>
        ))}
      </ol>
      <FieldForm
        fields={[
          {
            ...(guide.token ?? { label: `${bot.label} bot token`, placeholder: "Bot token" }),
            type: "password",
          },
        ]}
        submit={command.label("token", "Connect")}
        primary
        busy={!!command.busy}
        send={([token]: string[]): Promise<boolean> => command.run(`token ${token}`, "token")}
      />
      <TabStatus error="" loading={false} reply={command.reply} />
    </details>
  );
}

type ShellProps = {
  connected: ConnectedBot;
  reach: string | undefined;
  card: CardProps;
  switches?: ReactNode;
  rows: ReactNode;
  extra?: ReactNode;
};

function ConnectedCard({ connected, reach, card, switches, rows, extra }: ShellProps): ReactNode {
  const { bot, command } = connected;
  const { run, reply } = command;
  const isBusy = !!command.busy;
  return (
    <details className="card" open={bot.requests.length > 0 || !!bot.error} {...card}>
      <summary>
        <h3>
          {bot.label} {bot.name && <small>@{bot.name}</small>}
          <small>{stateOf(bot)}</small>
        </h3>
      </summary>
      <p className="note">
        {bot.link ? (
          <a href={bot.link} target="_blank" rel="noreferrer">
            Bot link
          </a>
        ) : (
          "Bot link not known yet"
        )}
        {reach}
      </p>
      <div className="row">
        <label>
          <input
            type="checkbox"
            checked={bot.on}
            disabled={isBusy}
            onChange={(event: ChangeEvent<HTMLInputElement>): Promise<boolean> =>
              run(event.target.checked ? "on" : "off")
            }
          />{" "}
          Bot
        </label>
        {switches}
      </div>
      <AccessRequests connected={connected} />
      <h4>
        Can talk <small>{bot.allow.length || "nobody yet"}</small>
      </h4>
      <ul className="card-list" hidden={bot.allow.length === 0}>
        {rows}
      </ul>
      {extra}
      <TabStatus error="" loading={false} reply={reply} />
      <button
        type="button"
        disabled={isBusy}
        onClick={() =>
          confirm(`Disconnect ${bot.label}? Its users stay for the next token.`) &&
          run("disconnect")
        }
      >
        Disconnect
      </button>
    </details>
  );
}

function stateOf(bot: BotStatus): string {
  if (bot.error) return `error: ${bot.error}`;
  return bot.on ? "on" : "off";
}

function AccessRequests({ connected }: { connected: ConnectedBot }): ReactNode {
  const { bot, command } = connected;
  const { run } = command;
  const isBusy = !!command.busy;
  return (
    <>
      {bot.requests.length > 0 && <h4>Waiting for you</h4>}
      <ul className="card-list" hidden={bot.requests.length === 0}>
        {bot.requests.map((request) => (
          <li key={request.id}>
            <span>{request.name}</span>
            <small>{request.text}</small>
            <time>{timeAgo(request.at)}</time>
            <div>
              <button type="button" disabled={isBusy} onClick={() => run(`ignore ${request.id}`)}>
                Ignore
              </button>
              <button
                type="button"
                className="primary"
                disabled={isBusy}
                onClick={() => run(`allow ${request.id}`)}
              >
                Allow
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

type PersonalAppProps = {
  connected: ConnectedBot;
  reach: string | undefined;
  card: CardProps;
};

function PersonalApp({ connected, reach, card }: PersonalAppProps): ReactNode {
  const { bot, command } = connected;
  const { run } = command;
  const isBusy = !!command.busy;
  return (
    <ConnectedCard
      connected={connected}
      reach={reach}
      card={card}
      switches={
        <label>
          <input
            type="checkbox"
            checked={bot.reports}
            disabled={isBusy}
            onChange={(event: ChangeEvent<HTMLInputElement>): Promise<boolean> =>
              run(`reports ${event.target.checked ? "on" : "off"}`)
            }
          />{" "}
          Reports
        </label>
      }
      rows={bot.allow.map((user) => (
        <li key={user.id}>
          <span>{user.name || user.id}</span>
          <small>{user.id}</small>
          {user.id === bot.owner && (
            <small className="owner" title="Its chat has the commands, the slips and the reports">
              Owner
            </small>
          )}
          <div>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => run(user.id === bot.owner ? "owner none" : `owner ${user.id}`)}
            >
              {user.id === bot.owner ? "Clear owner" : "Make owner"}
            </button>
            <button type="button" disabled={isBusy} onClick={() => run(`deny ${user.id}`)}>
              Remove
            </button>
          </div>
        </li>
      ))}
    />
  );
}

type ServerAppProps = {
  connected: ConnectedBot;
  users: Readonly<Record<string, string>>;
  reach: string | undefined;
  card: CardProps;
};

function ServerApp({ connected, users, reach, card }: ServerAppProps): ReactNode {
  const { bot, command } = connected;
  const { run, label } = command;
  const isBusy = !!command.busy;
  return (
    <ConnectedCard
      connected={connected}
      reach={reach}
      card={card}
      rows={bot.allow.map((user) => {
        const mapped = users[user.id];
        return (
          <li key={user.id}>
            <span>{user.name || user.id}</span>
            <small>{user.id}</small>
            <small>{mapped ? `server user: ${mapped}` : "not mapped to a server user"}</small>
            <div>
              {mapped && (
                <button type="button" disabled={isBusy} onClick={() => run(`map ${user.id} none`)}>
                  Unmap
                </button>
              )}
              <button type="button" disabled={isBusy} onClick={() => run(`deny ${user.id}`)}>
                Remove
              </button>
            </div>
          </li>
        );
      })}
      extra={
        <FieldForm
          fields={[
            { label: "Slack member id", placeholder: "Member id (U…)" },
            { label: "Server user", placeholder: "Server username" },
          ]}
          submit={label("map", "Map user")}
          busy={isBusy}
          send={([memberId, user]: string[]): Promise<boolean> =>
            run(`map ${memberId.trim()} ${user.trim()}`, "map")
          }
        />
      }
    />
  );
}
