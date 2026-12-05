import { type ReactNode, useEffect, useState } from "react";
import FieldForm from "./FieldForm.tsx";
import { ago, TabStatus, useLock, useResource, useRun } from "../shared.tsx";
import { MAILBOX_NAMES as NAMES } from "../types.ts";
import type {
  BotStatus,
  Connections as Conns,
  GitHostStatus,
  GitProvider,
  GitStatus,
  InboxStatus,
  MailboxKind,
  SecretRow,
  SecretsStatus,
} from "../../../src/core/wire.ts";

/** What the card says of an app it knows: how to get a bot token, how to reach the bot once it is on, and what its token field asks for when that is not "<label> bot token". Any other app gets the generic steps. */
const APPS: Record<
  string,
  { steps: ReactNode[]; reach?: string; token?: { label: string; placeholder: string } }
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
      " Invite the bot to a server you are in, open its profile there, and message it. In a channel of that server, anyone may mention it: it answers in a thread, reading only. In a channel opened with /discord channel add <channel id>, it writes code for the people you allowed, and what it does waits for you here.",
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
      " Find the bot under Apps in Slack and message it in its Messages tab (commands go through /lux). In a channel, anyone may @mention it (read-only thread); in a channel opened with /slack channel add <channel id>, allowed users have code written.",
    token: { label: "Slack app-level and bot tokens", placeholder: "xapp-… xoxb-…" },
  },
};
const GENERIC: (typeof APPS)[string] = {
  steps: [<>Make a bot in the app, copy its token and paste it below.</>],
};

/** The Connections tab: each chat app card connects a bot, shows how to reach it, and lists who waits for the owner's
 *  Allow and who can talk; then the Inbox card. `conns` is App's copy of GET /api/connections; while the tab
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
      <GitCard />
      <SecretsCard />
    </div>
  );
}

/** One chat app: connects a bot (the token goes only to POST /api/connections/<app>; the field clears once the server answered). Every
 *  button runs the same `/<app> <command>` the chat command does, one at a time (`busy` locks them until the answer),
 *  and the server's answer or its reason for refusing shows under the card. */
function AppCard({ s, reload }: { s: BotStatus; reload: () => void }) {
  const a = APPS[s.app] ?? GENERIC;
  const { busy, reply, run, label } = useRun(`/api/connections/${s.app}`, reload);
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
        <FieldForm
          fields={[
            {
              ...(a.token ?? { label: `${s.label} bot token`, placeholder: "Bot token" }),
              type: "password",
            },
          ]}
          submit={label("token", "Connect")}
          primary
          busy={!!busy}
          send={([token]) => run(`token ${token}`, "token")}
        />
        <TabStatus error="" loading={false} reply={reply} />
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
      {s.users === undefined && (
        <label>
          <input
            type="checkbox"
            checked={s.reports}
            disabled={!!busy}
            onChange={(e) => run(`reports ${e.target.checked ? "on" : "off"}`)}
          />{" "}
          Reports
        </label>
      )}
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
        {s.allow.map((u) => {
          const mapped = s.users?.[u.id];
          return (
            <li key={u.id}>
              <span>{u.name || u.id}</span>
              <small>{u.id}</small>
              {s.users !== undefined ? (
                <small>{mapped ? `server user: ${mapped}` : "not mapped to a server user"}</small>
              ) : (
                u.id === s.owner && (
                  <small className="owner">
                    Owner: its chat has the commands, the slips and the reports
                  </small>
                )
              )}
              <div>
                {s.users !== undefined ? (
                  mapped && (
                    <button type="button" disabled={!!busy} onClick={() => run(`map ${u.id} none`)}>
                      Unmap
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={() => run(u.id === s.owner ? "owner none" : `owner ${u.id}`)}
                  >
                    {u.id === s.owner ? "Clear owner" : "Make owner"}
                  </button>
                )}
                <button type="button" disabled={!!busy} onClick={() => run(`deny ${u.id}`)}>
                  Remove
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {s.users !== undefined && (
        <FieldForm
          fields={[
            { label: "Slack member id", placeholder: "Member id (U…)" },
            { label: "Server user", placeholder: "Server username" },
          ]}
          submit={label("map", "Map user")}
          busy={!!busy}
          send={([id, user]) => run(`map ${id.trim()} ${user.trim()}`, "map")}
        />
      )}
      <TabStatus error="" loading={false} reply={reply} />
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

/** The inbox's mailboxes and settings (never a secret or the Slack URL) and the `/inbox …` lines the chat takes, through POST /api/inbox. */
function InboxCard(p: { fetchInbox: () => void }) {
  const { data, error, gone, loading, load } = useResource<InboxStatus>("/api/inbox", 2000);
  const { busy, reply, run, label } = useRun("/api/inbox", load);
  const [locked, lock] = useLock();
  if (gone) return null;
  const forget = (q: string) => `${q} Its mail and sign-in are forgotten.`;
  const has = (k: MailboxKind) => !!data?.mailboxes.some((m) => m.kind === k);
  const source = !data
    ? ""
    : data.mailboxes.length
      ? data.mailboxes.map((m) => NAMES[m.kind]).join(", ")
      : "not set up";
  return (
    <section className="card">
      <h3>
        Inbox{" "}
        {data && (
          <small>
            {source}
            {data.mailboxes.length && !data.on ? ", off" : ""}
          </small>
        )}
      </h3>
      {data && (
        <>
          <h4>Mailboxes</h4>
          <ul className="card-list">
            {data.mailboxes.length === 0 && <li className="none">None.</li>}
            {data.mailboxes.map((m) => (
              <li key={m.kind}>
                <span>{NAMES[m.kind]}</span>
                <small>{m.kind === "mock" ? "mock mailbox" : m.owner || "not signed in"}</small>
                {m.error && <small>{`error: ${m.error}`}</small>}
                <div>
                  {m.kind !== "mock" && (
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={() => run(`/inbox login ${m.kind}`, `login ${m.kind}`)}
                      title="Opens the browser on the machine that runs the server"
                    >
                      {label(`login ${m.kind}`, "Sign in")}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={() =>
                      confirm(
                        m.kind === "mock"
                          ? "Remove the mock mailbox? Its mail is forgotten."
                          : forget(`Remove ${NAMES[m.kind]}?`),
                      ) && run(`/inbox remove ${m.kind}`, `remove ${m.kind}`)
                    }
                  >
                    {label(`remove ${m.kind}`, "Remove")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <dl className="facts">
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
            <button
              type="button"
              disabled={!!busy}
              onClick={() => {
                const real = data.mailboxes
                  .filter((m) => m.kind !== "mock")
                  .map((m) => NAMES[m.kind]);
                if (
                  real.length &&
                  !confirm(
                    `Use the mock mailbox? ${real.join(" and ")}, their mail and sign-in are forgotten.`,
                  )
                )
                  return;
                run("/inbox mock", "mock");
              }}
            >
              {label("mock", "Use mock")}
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
          <FieldForm
            fields={[
              { label: "Microsoft client id", placeholder: "Client id" },
              { label: "Microsoft tenant id", placeholder: "Tenant id" },
            ]}
            submit={label("outlook", has("outlook") ? "Replace Outlook" : "Add Outlook")}
            busy={!!busy}
            send={async ([client, tenant]) =>
              (!has("outlook") || confirm(forget("Replace Outlook?"))) &&
              (await run(`/inbox outlook ${client} ${tenant}`, "outlook"))
            }
          />
          <ol className="steps">
            <li>
              Open{" "}
              <a
                href="https://console.cloud.google.com/auth/overview/personal"
                target="_blank"
                rel="noreferrer"
              >
                Google Cloud personal setup
              </a>
              , choose Desktop app, copy the Client ID and Client secret (the secret shows once).
            </li>
            <li>
              Enable the{" "}
              <a
                href="https://console.cloud.google.com/apis/library/gmail.googleapis.com"
                target="_blank"
                rel="noreferrer"
              >
                Gmail API
              </a>{" "}
              and the{" "}
              <a
                href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com"
                target="_blank"
                rel="noreferrer"
              >
                Google Calendar API
              </a>{" "}
              for that project.
            </li>
            <li>
              Paste both below, then press Sign in on the Gmail row. The browser opens on the
              machine that runs the server; tick both permissions.
            </li>
          </ol>
          <FieldForm
            fields={[
              { label: "Google client id", placeholder: "Google client id" },
              { label: "Google client secret", placeholder: "Client secret", type: "password" },
            ]}
            submit={label("gmail", has("gmail") ? "Replace Gmail" : "Add Gmail")}
            busy={!!busy}
            send={async ([id, secret]) =>
              (!has("gmail") || confirm(forget("Replace Gmail?"))) &&
              (await run(`/inbox gmail ${id} ${secret}`, "gmail"))
            }
          />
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
          <FieldForm
            fields={[{ label: "Sender to skip", placeholder: "Sender to skip" }]}
            submit={label("skip", "Skip")}
            busy={!!busy}
            send={([x]) => run(`/inbox skip ${x}`, "skip")}
          />
          <FieldForm
            fields={[
              { label: "Days to keep mail", placeholder: "Days to keep mail", type: "number" },
            ]}
            submit={label("keep", "Keep")}
            busy={!!busy}
            send={([n]) => run(`/inbox keep ${n}`, "keep")}
          />
          <FieldForm
            fields={[
              { label: "Inbox Slack webhook", placeholder: "Slack webhook URL", type: "password" },
            ]}
            submit={label("slack", "Set Slack")}
            busy={!!busy}
            send={([u]) => run(`/inbox slack ${u}`, "slack")}
          >
            {data.slack && (
              <button
                type="button"
                disabled={!!busy}
                onClick={() => run("/inbox slack off", "slack")}
              >
                Off
              </button>
            )}
          </FieldForm>
        </>
      )}
      <TabStatus error={error} loading={loading} reply={reply} />
    </section>
  );
}

/** `primary`: the host whose Connect button is the card's main action. */
const GIT_LABELS: Record<GitProvider, { name: string; tokenHint: string; primary: boolean }> = {
  gitlab: { name: "GitLab", tokenHint: "Personal access token (api scope)", primary: true },
  github: { name: "GitHub", tokenHint: "Personal access token (repo scope)", primary: false },
};

function GitHostForm(p: {
  host: GitHostStatus;
  busy: boolean;
  submit: ReactNode;
  send: (token: string, url: string) => Promise<boolean>;
}) {
  const info = GIT_LABELS[p.host.provider];
  const [token, setToken] = useState("");
  const [url, setUrl] = useState("");
  const go = async () => {
    const t = token.trim();
    if (!t) return;
    if (await p.send(t, url.trim())) {
      setToken("");
      setUrl("");
    }
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void go();
      }}
    >
      <input
        type="password"
        autoComplete="off"
        placeholder={info.tokenHint}
        aria-label={`${info.name} token`}
        value={token}
        onChange={(e) => setToken(e.target.value)}
      />
      <input
        type="text"
        autoComplete="off"
        placeholder={`${p.host.url} (optional)`}
        aria-label={`${info.name} URL`}
        value={url}
        onChange={(e) => setUrl(e.target.value)}
      />
      <button className={info.primary ? "primary" : undefined} type="submit" disabled={p.busy}>
        {p.submit}
      </button>
    </form>
  );
}

/** GitLab / GitHub hosting credentials (never returned by GET /api/git), polling controls, and detected remote. */
function GitCard() {
  const { data, error, gone, loading, load } = useResource<GitStatus>("/api/git", 2000);
  const { busy, reply, run, label } = useRun("/api/git", load);
  if (gone) return null;
  const connectedNames = data
    ? data.hosts.filter((h) => h.connected).map((h) => GIT_LABELS[h.provider].name)
    : [];
  const summary = !data ? "" : connectedNames.length > 0 ? connectedNames.join(", ") : "not set up";

  return (
    <section className="card">
      <h3>
        Git Hosting{" "}
        {data && (
          <small>
            {summary}
            {connectedNames.length > 0 && !data.on ? ", off" : ""}
          </small>
        )}
      </h3>
      {data && (
        <>
          <dl className="facts">
            <dt>Remote</dt>
            <dd>
              {data.remote
                ? `${GIT_LABELS[data.remote.provider].name} · ${data.remote.project_path} (${data.remote.base_url})`
                : "none detected"}
            </dd>
            <dt>Polling</dt>
            <dd>every {data.poll_interval_s}s</dd>
            <dt>Bot</dt>
            <dd>{data.bot ? "on" : "off"}</dd>
          </dl>
          <div className="row">
            <button
              type="button"
              disabled={!!busy}
              onClick={() => run(data.on ? "/git off" : "/git on", "on")}
            >
              {label("on", data.on ? "Turn off" : "Turn on")}
            </button>
            <button
              type="button"
              className="primary"
              disabled={!!busy}
              onClick={() => run("/git poll", "poll")}
            >
              {label("poll", "Check now")}
            </button>
            <button
              type="button"
              disabled={!!busy}
              onClick={() => run(data.bot ? "/git bot off" : "/git bot on", "bot")}
            >
              {label("bot", data.bot ? "Turn bot off" : "Turn bot on")}
            </button>
          </div>
          <p className="note">
            The bot answers <code>@luxebots</code> in this repo's issues (it starts a feature) and
            in reviews of its own requests (it starts a fix round). It acts as the account of your
            token, only on someone who can write to the project, and every gate stays yours.
          </p>
          <h4>Hosts</h4>
          <ul className="card-list">
            {data.hosts.map((h) => (
              <li key={h.provider}>
                <span>{GIT_LABELS[h.provider].name}</span>
                <small>{h.connected ? `@${h.user} · ${h.url}` : `not connected · ${h.url}`}</small>
                {h.error && <small>{`error: ${h.error}`}</small>}
                <div>
                  {h.connected && (
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={() =>
                        confirm(`Disconnect ${GIT_LABELS[h.provider].name}?`) &&
                        run(`/git disconnect ${h.provider}`, `disconnect ${h.provider}`)
                      }
                    >
                      {label(`disconnect ${h.provider}`, "Disconnect")}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {data.hosts.map((h) => (
            <GitHostForm
              key={h.provider}
              host={h}
              busy={!!busy}
              submit={label(
                h.provider,
                h.connected
                  ? `Update ${GIT_LABELS[h.provider].name}`
                  : `Connect ${GIT_LABELS[h.provider].name}`,
              )}
              send={(token, url) =>
                run(`/git ${h.provider} ${token}${url ? ` ${url}` : ""}`, h.provider)
              }
            />
          ))}
          <FieldForm
            fields={[
              {
                label: "Git poll interval (seconds)",
                placeholder: "Poll interval (10-3600s)",
                type: "number",
              },
            ]}
            submit={label("interval", "Set interval")}
            busy={!!busy}
            send={([secs]) => run(`/git interval ${secs}`, "interval")}
          />
        </>
      )}
      <TabStatus error={error} loading={loading} reply={reply} />
    </section>
  );
}

/** What a row of the card says of when a secret was kept and when its provider last took it. */
function when(r: SecretRow): string {
  if (r.needs_reset) return "needs to be set again";
  if (!r.set) return "not set";
  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : "never");
  return `set ${day(r.updated_at)} · checked ${day(r.verified_at)}`;
}

/** Every key and token luxebots keeps (Settings › Connections): names and state only, a value goes in once through POST /api/secrets and is never shown again. The ones with a flow of their own say where to set them. */
function SecretsCard() {
  const { data, error, gone, loading, load } = useResource<SecretsStatus>("/api/secrets", 2000);
  const { busy, reply, run, label } = useRun("/api/secrets", load);
  if (gone) return null;
  return (
    <section className="card">
      <h3>Keys &amp; tokens</h3>
      {data && (
        <>
          <p className="note">
            Everything luxebots keeps secret is in one file, <code>secrets.json</code> in its home
            (plain text; the home is closed to other accounts). Or use{" "}
            <code>luxebots secret list|set|drop</code>: a change reaches the running server within
            seconds.
          </p>
          <ul className="card-list">
            <li>
              <span>Claude subscription</span>
              <small>
                {data.subscription ? "signed in" : "not signed in"} · kept by Claude Code itself
                (/login)
              </small>
            </li>
            {data.secrets.map((r) => (
              <li key={r.name}>
                <span>{r.label}</span>
                <small>
                  <code>{r.name}</code> · {when(r)}
                </small>
                {r.where !== null && <small>set with {r.where}</small>}
                {r.set && (
                  <div>
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={() =>
                        confirm(`Drop ${r.label}?`) &&
                        run(`/secret drop ${r.name}`, `drop ${r.name}`)
                      }
                    >
                      {label(`drop ${r.name}`, "Drop")}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {data.secrets
            .filter((r) => r.where === null)
            .map((r) => (
              <FieldForm
                key={r.name}
                fields={[{ label: r.label, placeholder: "Value", type: "password" }]}
                submit={label(`set ${r.name}`, r.set ? "Replace" : "Keep")}
                busy={!!busy}
                send={([value]) => run(`/secret set ${r.name} ${value}`, `set ${r.name}`)}
              />
            ))}
        </>
      )}
      <TabStatus error={error} loading={loading} reply={reply} />
    </section>
  );
}
