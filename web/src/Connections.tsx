import { type ReactNode, useEffect, useState } from "react";
import { ago, TabStatus, useLock, useResource, useRun } from "./shared";
import type { BotStatus, Connections as Conns, InboxStatus } from "../../src/wire.ts";

/** What the card says of an app it knows: how to get a bot token, and how to reach the bot once it is on. Any other app gets the generic steps. */
const APPS: Record<string, { steps: ReactNode[]; reach?: string }> = {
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
        Bot, then Reset Token: copy it and paste it below. No privileged intent or Interactions
        Endpoint URL is needed.
      </>,
    ],
    reach: " Invite the bot to a server you are in, open its profile there, and message it.",
  },
};
const GENERIC: (typeof APPS)[string] = {
  steps: [<>Make a bot in the app, copy its token and paste it below.</>],
};

/** The Connections tab: each chat app card connects a bot, shows how to reach it, and lists who waits for the owner's
 *  Allow and who can talk; then the Outlook inbox card. `conns` is App's copy of GET /api/connections; while the tab
 *  is open it asks `reload` every 2 s. `fetchInbox` sends `/inbox` into the Inbox chat and opens it. */
export default function Connections(p: {
  conns: Conns;
  reload: () => void;
  fetchInbox: () => void;
}) {
  useEffect(() => {
    const t = setInterval(p.reload, 2000);
    return () => clearInterval(t);
  }, [p.reload]);
  return (
    <div className="tab">
      {Object.keys(p.conns).length > 0 && (
        <p className="note">
          Chat with the team from{" "}
          {Object.values(p.conns)
            .map((s) => s.label)
            .join(" or ")}
          . Strangers who write to the bot wait here until you allow them.
        </p>
      )}
      {Object.values(p.conns).map((s) => (
        <AppCard key={s.app} s={s} reload={p.reload} />
      ))}
      <InboxCard fetchInbox={p.fetchInbox} />
    </div>
  );
}

/** One chat app: connects a bot (the token goes only to POST /api/connections/<app> and is cleared at once). Every
 *  button runs the same `/<app> <command>` the chat command does, one at a time (`busy` locks them until the answer),
 *  and the server's answer or its reason for refusing shows under the card. */
function AppCard({ s, reload }: { s: BotStatus; reload: () => void }) {
  const a = APPS[s.app] ?? GENERIC;
  const { busy, reply, run } = useRun(`/api/connections/${s.app}`, reload);
  const [token, setToken] = useState("");
  const connect = () => {
    const t = token.trim();
    if (!t) return;
    setToken("");
    run(`token ${t}`, "token");
  };
  const note = reply && <p className="note">{reply}</p>;
  if (!s.connected)
    return (
      <section className="card">
        <h3>{s.label}</h3>
        <ol>
          {a.steps.map((step, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of steps, never reordered
            <li key={i}>{step}</li>
          ))}
        </ol>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            connect();
          }}
        >
          <input
            type="password"
            autoComplete="off"
            placeholder="Bot token"
            aria-label={`${s.label} bot token`}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          <button className="primary" type="submit" disabled={!!busy}>
            Connect
          </button>
        </form>
        {note}
      </section>
    );
  return (
    <section className="card">
      <h3>
        {s.label} {s.name && <small>@{s.name}</small>}
        <small>{s.error ? `error: ${s.error}` : s.on ? "on" : "off"}</small>
      </h3>
      <p className="note">
        How to reach:{" "}
        {s.link ? (
          <a href={s.link} target="_blank" rel="noreferrer">
            {s.link}
          </a>
        ) : (
          "not known yet"
        )}
        {a.reach}
      </p>
      <label>
        <input
          type="checkbox"
          checked={s.on}
          disabled={!!busy}
          onChange={(e) => run(e.target.checked ? "on" : "off")}
        />{" "}
        Bot
      </label>
      <label>
        <input
          type="checkbox"
          checked={s.reports}
          disabled={!!busy}
          onChange={(e) => run(`reports ${e.target.checked ? "on" : "off"}`)}
        />{" "}
        Reports
      </label>
      <h4>Waiting for you</h4>
      <ul className="card-list">
        {s.requests.length === 0 && <li className="none">Nobody is waiting.</li>}
        {s.requests.map((r) => (
          <li key={r.id}>
            <span>{r.name}</span>
            <small>{r.text}</small>
            <time>{ago(r.at)}</time>
            <div>
              <button type="button" disabled={!!busy} onClick={() => run(`ignore ${r.id}`)}>
                Ignore
              </button>
              <button
                type="button"
                className="primary"
                disabled={!!busy}
                onClick={() => run(`allow ${r.id}`)}
              >
                Allow
              </button>
            </div>
          </li>
        ))}
      </ul>
      <h4>Can talk</h4>
      <ul className="card-list">
        {s.allow.length === 0 && <li className="none">Nobody yet.</li>}
        {s.allow.map((u) => (
          <li key={u.id}>
            <span>{u.name || u.id}</span>
            <small>{u.id}</small>
            <div>
              <button type="button" disabled={!!busy} onClick={() => run(`deny ${u.id}`)}>
                Remove
              </button>
            </div>
          </li>
        ))}
      </ul>
      {note}
      <button
        type="button"
        disabled={!!busy}
        onClick={() =>
          confirm(`Disconnect ${s.label}? Its users stay for the next token.`) && run("disconnect")
        }
      >
        Disconnect
      </button>
    </section>
  );
}

/** Outlook inbox: its state (never the Slack URL) and the `/inbox …` lines the chat takes, through POST /api/inbox. */
function InboxCard(p: { fetchInbox: () => void }) {
  const { data, error, loading, load } = useResource<InboxStatus>("/api/inbox", 2000);
  const { busy, reply, run, label } = useRun("/api/inbox", load);
  const [ids, setIds] = useState({ client: "", tenant: "" });
  const [skip, setSkip] = useState("");
  const [keep, setKeep] = useState("");
  const [url, setUrl] = useState("");
  const [locked, lock] = useLock();
  const source = !data
    ? ""
    : data.source === "graph"
      ? "Microsoft"
      : data.source === "mock"
        ? "mock"
        : "not set up";
  const setup = () => {
    const client = ids.client.trim();
    const tenant = ids.tenant.trim();
    if (!client || !tenant) return;
    setIds({ client: "", tenant: "" });
    run(`/inbox setup ${client} ${tenant}`, "setup");
  };
  const addSkip = () => {
    const x = skip.trim();
    if (!x) return;
    setSkip("");
    run(`/inbox skip ${x}`, "skip");
  };
  const setKeepDays = () => {
    const n = keep.trim();
    if (!n) return;
    setKeep("");
    run(`/inbox keep ${n}`, "keep");
  };
  const slack = () => {
    const u = url.trim();
    if (!u) return;
    setUrl("");
    run(`/inbox slack ${u}`, "slack");
  };
  return (
    <section className="card">
      <h3>
        Outlook inbox{" "}
        {data && (
          <small>
            {source}
            {data.source && !data.on ? ", off" : ""}
          </small>
        )}
      </h3>
      {data && (
        <>
          <dl className="facts">
            {data.owner && (
              <>
                <dt>Mailbox</dt>
                <dd>{data.owner}</dd>
              </>
            )}
            <dt>Digest</dt>
            <dd>
              {data.digest_at}, checked every {Math.round(data.interval_s / 60)} min
            </dd>
            <dt>Keeps mail</dt>
            <dd>{data.keep_days} days</dd>
            <dt>Slack</dt>
            <dd>{data.slack ? "on" : "off"}</dd>
            <dt>Cost</dt>
            <dd>${data.cost_usd.toFixed(3)}</dd>
          </dl>
          <div className="row">
            <button type="button" disabled={!!busy} onClick={() => run("/inbox mock", "mock")}>
              {label("mock", "Use mock")}
            </button>
            <button
              type="button"
              disabled={!!busy}
              onClick={() => run("/inbox login", "login")}
              title="Opens the browser on the machine that runs the server"
            >
              {label("login", "Sign in")}
            </button>
            <button
              type="button"
              disabled={!!busy}
              onClick={() => run(data.on ? "/inbox off" : "/inbox on", "on")}
            >
              {label("on", data.on ? "Turn off" : "Turn on")}
            </button>
            <button
              type="button"
              className="primary"
              disabled={locked}
              onClick={() => {
                lock();
                p.fetchInbox();
              }}
            >
              Fetch now
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setup();
            }}
          >
            <input
              autoComplete="off"
              placeholder="Client id"
              aria-label="Microsoft client id"
              value={ids.client}
              onChange={(e) => setIds({ ...ids, client: e.target.value })}
            />
            <input
              autoComplete="off"
              placeholder="Tenant id"
              aria-label="Microsoft tenant id"
              value={ids.tenant}
              onChange={(e) => setIds({ ...ids, tenant: e.target.value })}
            />
            <button type="submit" disabled={!!busy}>
              {label("setup", "Setup")}
            </button>
          </form>
          <h4>Skipped senders</h4>
          <ul className="card-list">
            {data.skip.length === 0 && <li className="none">None.</li>}
            {data.skip.map((x) => (
              <li key={x}>
                <span>{x}</span>
                <div>
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={() => run(`/inbox unskip ${x}`, `unskip ${x}`)}
                  >
                    {label(`unskip ${x}`, "Remove")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              addSkip();
            }}
          >
            <input
              autoComplete="off"
              placeholder="Sender to skip"
              aria-label="Sender to skip"
              value={skip}
              onChange={(e) => setSkip(e.target.value)}
            />
            <button type="submit" disabled={!!busy}>
              {label("skip", "Skip")}
            </button>
          </form>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setKeepDays();
            }}
          >
            <input
              type="number"
              min={1}
              placeholder="Days to keep mail"
              aria-label="Days to keep mail"
              value={keep}
              onChange={(e) => setKeep(e.target.value)}
            />
            <button type="submit" disabled={!!busy}>
              {label("keep", "Keep")}
            </button>
          </form>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              slack();
            }}
          >
            <input
              type="password"
              autoComplete="off"
              placeholder="Slack webhook URL"
              aria-label="Inbox Slack webhook"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <button type="submit" disabled={!!busy}>
              {label("slack", "Set Slack")}
            </button>
            {data.slack && (
              <button
                type="button"
                disabled={!!busy}
                onClick={() => run("/inbox slack off", "slack")}
              >
                Off
              </button>
            )}
          </form>
        </>
      )}
      <TabStatus error={error} loading={loading} reply={reply} />
    </section>
  );
}
