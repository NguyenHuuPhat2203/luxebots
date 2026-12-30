// One chat app's card of the Connections tab: its steps to connect a bot, then, once connected, who waits for the owner's
// Allow and who can talk. A personal install and a company server differ in who may talk (an owner, or members mapped to
// server users), so each has its own card body over the shared shell.
import type { ReactNode } from "react";
import type { BotStatus } from "../../../src/core/wire.ts";
import {
  timeAgo,
  CARD_POLL_MS,
  type CardProps,
  type CardAction,
  TabStatus,
  useOpen,
  usePoll,
  useRun,
} from "../shared.tsx";
import FieldForm from "./FieldForm.tsx";

/** What the card says of an app it knows: how to get a bot token, how to reach the bot once it is on (`serverReach`: on a company server), and what its token field asks for when that is not "<label> bot token". Any other app gets the generic steps. */
const APPS: Record<
  string,
  {
    steps: ReactNode[];
    reach?: string;
    serverReach?: string;
    token?: { label: string; placeholder: string };
  }
> = {
  telegram: {
    steps: [
      <>
        Open{" "}
        <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">
          @BotFather
        </a>{" "}
        in Telegram and send <code>/newbot</code>.
      </>,
      <>Copy the token it gives you and paste it below.</>,
    ],
  },
  discord: {
    steps: [
      <>
        Open the{" "}
        <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">
          Developer Portal
        </a>{" "}
        and make a New Application.
      </>,
      <>
        Bot, then Reset Token: copy it and paste it below. Turn on Message Content Intent there too,
        so a thread goes on without a mention. No Interactions Endpoint URL is needed.
      </>,
    ],
    reach:
      ": invite it, then message it. Mentioned in a server channel it answers in a thread, reading only; in a channel added with /discord channel add <id> it writes code for the people you allowed.",
  },
  slack: {
    steps: [
      <>
        Open{" "}
        <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">
          Your Apps
        </a>
        , Create New App, From a manifest, and paste <code>docs/slack-app-manifest.json</code> of
        luxebots. Install the app to your workspace.
      </>,
      <>
        Basic Information, App-Level Tokens: generate one with the <code>connections:write</code>{" "}
        scope and copy it (<code>xapp-…</code>).
      </>,
      <>
        Install App: copy the Bot User OAuth Token (<code>xoxb-…</code>). Paste both below, with a
        space between.
      </>,
    ],
    reach:
      ". Find the bot under Apps in Slack and message it (commands go through /lux). In a channel, anyone may @mention it (read-only thread); in a channel opened with /slack channel add <channel id>, allowed users have code written.",
    serverReach:
      ". Find the bot under Apps in Slack: once an admin has mapped you to a server user, message it in its Messages tab (commands go through /lux).",
    token: { label: "Slack app-level and bot tokens", placeholder: "xapp-… xoxb-…" },
  },
};
type App = (typeof APPS)[string];
const GENERIC: App = {
  steps: [<>Make a bot in the app, copy its token and paste it below.</>],
};

type Kit = { s: BotStatus; ctl: CardAction };

/** One chat app: connects a bot (the token goes only to POST /api/connections/<app>; the field clears once the server answered). Every
 *  button runs the same `/<app> <command>` the chat command does, one at a time (`busy` locks them until the answer),
 *  and the server's answer or its reason for refusing shows under the card. A card is polled (`reload`) only while it is open. */
export default function AppCard({ s, reload }: { s: BotStatus; reload: () => void }) {
  const a = APPS[s.app] ?? GENERIC;
  const ctl = useRun(`/api/connections/${s.app}`, reload);
  const card = useOpen();
  usePoll(reload, card.open && s.connected ? CARD_POLL_MS : 0);
  if (!s.connected) return <ConnectApp s={s} app={a} ctl={ctl} card={card.props} />;
  const kit: Kit = { s, ctl };
  return s.users !== undefined ? (
    <ServerApp
      kit={kit}
      users={s.users}
      reach={a.serverReach ?? a.reach}
      reply={ctl.reply}
      card={card.props}
    />
  ) : (
    <PersonalApp kit={kit} reach={a.reach} reply={ctl.reply} card={card.props} />
  );
}

/** An app with no bot yet: how to make one, and the token field. */
function ConnectApp(p: { s: BotStatus; app: App; ctl: CardAction; card: CardProps }) {
  const { s, ctl } = p;
  return (
    <details className="card" {...p.card}>
      <summary>
        <h3>
          {s.label} <small>not connected</small>
        </h3>
      </summary>
      <ol>
        {p.app.steps.map((step, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of steps, never reordered
          <li key={i}>{step}</li>
        ))}
      </ol>
      <FieldForm
        fields={[
          {
            ...(p.app.token ?? { label: `${s.label} bot token`, placeholder: "Bot token" }),
            type: "password",
          },
        ]}
        submit={ctl.label("token", "Connect")}
        primary
        busy={!!ctl.busy}
        send={([token]) => ctl.run(`token ${token}`, "token")}
      />
      <TabStatus error="" loading={false} reply={ctl.reply} />
    </details>
  );
}

/** What every connected card has: its head, the bot's link, the Bot switch, who waits for an Allow, who can talk (`rows`,
 *  each kind's own), then each kind's extras and the Disconnect. */
function Shell(p: {
  kit: Kit;
  reach: string | undefined;
  reply: string;
  card: CardProps;
  switches?: ReactNode;
  rows: ReactNode;
  extra?: ReactNode;
}) {
  const { s, ctl } = p.kit;
  const { run } = ctl;
  const busy = !!ctl.busy;
  return (
    <details className="card" open={s.requests.length > 0 || !!s.error} {...p.card}>
      <summary>
        <h3>
          {s.label} {s.name && <small>@{s.name}</small>}
          <small>{s.error ? `error: ${s.error}` : s.on ? "on" : "off"}</small>
        </h3>
      </summary>
      <p className="note">
        {s.link ? (
          <a href={s.link} target="_blank" rel="noreferrer">
            Bot link
          </a>
        ) : (
          "Bot link not known yet"
        )}
        {p.reach}
      </p>
      <div className="row">
        <label>
          <input
            type="checkbox"
            checked={s.on}
            disabled={busy}
            onChange={(e) => run(e.target.checked ? "on" : "off")}
          />{" "}
          Bot
        </label>
        {p.switches}
      </div>
      {s.requests.length > 0 && <h4>Waiting for you</h4>}
      <ul className="card-list" hidden={s.requests.length === 0}>
        {s.requests.map((r) => (
          <li key={r.id}>
            <span>{r.name}</span>
            <small>{r.text}</small>
            <time>{timeAgo(r.at)}</time>
            <div>
              <button type="button" disabled={busy} onClick={() => run(`ignore ${r.id}`)}>
                Ignore
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => run(`allow ${r.id}`)}
              >
                Allow
              </button>
            </div>
          </li>
        ))}
      </ul>
      <h4>
        Can talk <small>{s.allow.length || "nobody yet"}</small>
      </h4>
      <ul className="card-list" hidden={s.allow.length === 0}>
        {p.rows}
      </ul>
      {p.extra}
      <TabStatus error="" loading={false} reply={p.reply} />
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          confirm(`Disconnect ${s.label}? Its users stay for the next token.`) && run("disconnect")
        }
      >
        Disconnect
      </button>
    </details>
  );
}

/** A personal install: one of the people who may talk is its owner, whose chat has the commands, the slips and the reports. */
function PersonalApp(p: { kit: Kit; reach: string | undefined; reply: string; card: CardProps }) {
  const { s, ctl } = p.kit;
  const { run } = ctl;
  const busy = !!ctl.busy;
  return (
    <Shell
      {...p}
      switches={
        <label>
          <input
            type="checkbox"
            checked={s.reports}
            disabled={busy}
            onChange={(e) => run(`reports ${e.target.checked ? "on" : "off"}`)}
          />{" "}
          Reports
        </label>
      }
      rows={s.allow.map((u) => (
        <li key={u.id}>
          <span>{u.name || u.id}</span>
          <small>{u.id}</small>
          {u.id === s.owner && (
            <small className="owner" title="Its chat has the commands, the slips and the reports">
              Owner
            </small>
          )}
          <div>
            <button
              type="button"
              disabled={busy}
              onClick={() => run(u.id === s.owner ? "owner none" : `owner ${u.id}`)}
            >
              {u.id === s.owner ? "Clear owner" : "Make owner"}
            </button>
            <button type="button" disabled={busy} onClick={() => run(`deny ${u.id}`)}>
              Remove
            </button>
          </div>
        </li>
      ))}
    />
  );
}

/** A company server: the people who may talk are mapped to server users (`users`: member id to username). */
function ServerApp(p: {
  kit: Kit;
  users: Readonly<Record<string, string>>;
  reach: string | undefined;
  reply: string;
  card: CardProps;
}) {
  const { s, ctl } = p.kit;
  const { run } = ctl;
  const busy = !!ctl.busy;
  return (
    <Shell
      kit={p.kit}
      reach={p.reach}
      reply={p.reply}
      card={p.card}
      rows={s.allow.map((u) => {
        const mapped = p.users[u.id];
        return (
          <li key={u.id}>
            <span>{u.name || u.id}</span>
            <small>{u.id}</small>
            <small>{mapped ? `server user: ${mapped}` : "not mapped to a server user"}</small>
            <div>
              {mapped && (
                <button type="button" disabled={busy} onClick={() => run(`map ${u.id} none`)}>
                  Unmap
                </button>
              )}
              <button type="button" disabled={busy} onClick={() => run(`deny ${u.id}`)}>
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
          submit={ctl.label("map", "Map user")}
          busy={busy}
          send={([id, user]) => run(`map ${id.trim()} ${user.trim()}`, "map")}
        />
      }
    />
  );
}
