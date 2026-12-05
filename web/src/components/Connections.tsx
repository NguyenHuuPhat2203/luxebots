import { type ReactNode, useEffect, useState } from "react";
import FieldForm from "./FieldForm.tsx";
import McpCard from "./McpCard.tsx";
import { post } from "../api.ts";
import { HOSTS, shipsThrough, tokenPage } from "../git.ts";
import { ago, TabStatus, useLock, useResource, useRun } from "../shared.tsx";
import { MAILBOX_NAMES as NAMES } from "../types.ts";
import type {
  BotStatus,
  Connections as Conns,
  GitHostStatus,
  GitProvider,
  GitRemoteView,
  GitStatus,
  InboxStatus,
  MailboxKind,
  SecretRow,
  SecretsStatus,
} from "../../../src/core/wire.ts";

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
      {Object.values(p.conns).map((s) => (
        <AppCard key={s.app} s={s} reload={p.reload} />
      ))}
      <InboxCard fetchInbox={p.fetchInbox} />
      <GitCard />
      <McpCard />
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
      <details className="card">
        <summary>
          <h3>
            {s.label} <small>not connected</small>
          </h3>
        </summary>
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
      </details>
    );
  return (
    <details className="card" open={s.requests.length > 0 || !!s.error}>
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
        {s.users !== undefined ? (a.serverReach ?? a.reach) : a.reach}
      </p>
      <div className="row">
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
      </div>
      {s.requests.length > 0 && <h4>Waiting for you</h4>}
      <ul className="card-list" hidden={s.requests.length === 0}>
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
      <h4>
        Can talk <small>{s.allow.length || "nobody yet"}</small>
      </h4>
      <ul className="card-list" hidden={s.allow.length === 0}>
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
                  <small
                    className="owner"
                    title="Its chat has the commands, the slips and the reports"
                  >
                    Owner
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
    </details>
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
    <details className="card">
      <summary>
        <h3>
          Inbox{" "}
          {data && (
            <small>
              {source}
              {data.mailboxes.length && !data.on ? ", off" : ""}
            </small>
          )}
        </h3>
      </summary>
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
              { label: "Gmail client secret", placeholder: "Client secret", type: "password" },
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
    </details>
  );
}

/** Connect a host, or give it a new token: the page that makes one with what luxebots needs filled in, then the token
 *  field. The token goes only into the `/git <host>` line of POST /api/git; it stays in the field when the host refused
 *  it, and `done` runs once the host took it. `cancel` null: the panel is the card's main step and stays. */
function GitConnect(p: {
  host: GitHostStatus;
  remote: GitRemoteView | null;
  busy: boolean;
  done: () => void;
  cancel: (() => void) | null;
}) {
  const { name, server } = HOSTS[p.host.provider];
  const [token, setToken] = useState("");
  const [url, setUrl] = useState("");
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState("");
  const typed = url.trim().replace(/\/+$/, "");
  const base = /^https:\/\/[^/\s]+/i.test(typed) ? typed : p.host.url;
  const mine =
    p.remote?.provider === p.host.provider && p.remote.base_url === base ? p.remote : null;
  const owner = mine ? mine.project_path.split("/")[0] : "";
  const go = async () => {
    const t = token.trim();
    if (!t || sending) return;
    setSending(true);
    const r = await post<{ reply: string }>("/api/git", {
      command: `/git ${p.host.provider} ${t}${typed ? ` ${typed}` : ""}`,
    });
    setSending(false);
    const said = r.ok ? r.body.reply : r.error;
    // the line `/git <host>` says once the host took the token; anything else is why it did not
    if (said.startsWith(`${p.host.provider}: connected`)) {
      setToken("");
      setRefused("");
      p.done();
    } else setRefused(said.replace(/^\/git failed: /, ""));
  };
  const link = (href: string, text: string) => (
    <a href={href} target="_blank" rel="noreferrer">
      {text}
    </a>
  );
  return (
    <div className="git-connect">
      <h4>{p.host.connected ? `A new token for ${name}` : `Connect ${name}`}</h4>
      <ol>
        {p.host.provider === "github" ? (
          <li>
            {link(tokenPage("github", base, owner), "Make a token on GitHub")}: its name and the
            rights luxebots needs (contents, pull requests, issues and workflows, to write) are
            filled in. Under Repository access choose Only select repositories and pick{" "}
            {mine ? <code>{mine.project_path}</code> : "the repos luxebots works on"}, then Generate
            token. A repo where you are an outside collaborator takes a{" "}
            {link(tokenPage("github", base, "", true), "classic token")} instead.
          </li>
        ) : (
          <li>
            {link(tokenPage("gitlab", base), "Make a token on GitLab")}: its name and the api scope
            are filled in. Pick an expiry date, then Create token.
          </li>
        )}
        <li>
          Paste it here. luxebots asks {name} whose it is, then keeps it in{" "}
          <code>secrets.json</code> and never shows it again.
        </li>
      </ol>
      <details>
        <summary>On {server}?</summary>
        <input
          type="url"
          autoComplete="off"
          placeholder={`https://${p.host.provider}.example.com`}
          aria-label={`${server} address`}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
      </details>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <input
          type="password"
          autoComplete="off"
          placeholder={`${name} token`}
          aria-label={`${name} token`}
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <button className="primary" type="submit" disabled={p.busy || sending}>
          {sending ? "checking…" : `Connect ${name}`}
        </button>
        {p.cancel && (
          <button type="button" onClick={p.cancel}>
            Cancel
          </button>
        )}
      </form>
      {refused && (
        <p className="tab-reply" role="alert">
          {refused}
        </p>
      )}
    </div>
  );
}

/** Git hosting: this repo's remote and whether features ship there, the hosts (no token ever comes back from GET
 *  /api/git), then, once one is connected, shipping, the repo bot and how often merges are looked for. The connect
 *  panel of the remote's host is open while that host is not connected; `open` is the one a button opened (null:
 *  the human closed it). */
function GitCard() {
  const { data, error, gone, loading, load } = useResource<GitStatus>("/api/git", 2000);
  const { busy, reply, run, label } = useRun("/api/git", load);
  const [open, setOpen] = useState<GitProvider | null | undefined>(undefined);
  if (gone) return null;
  if (!data) {
    return (
      <details className="card">
        <summary>
          <h3>Git hosting</h3>
        </summary>
        <TabStatus error={error} loading={loading} reply={reply} />
      </details>
    );
  }
  const remote = data.remote;
  const at = shipsThrough(data);
  const connected = data.hosts.filter((h) => h.connected);
  const remoteHost = remote ? data.hosts.find((h) => h.provider === remote.provider) : undefined;
  const shown =
    open !== undefined ? open : remoteHost && !remoteHost.connected ? remoteHost.provider : null;
  const request = remote ? HOSTS[remote.provider].request : "request to merge";
  const state = !remote ? "none" : at ? "ready" : "wait";
  return (
    <details className="card">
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
      <p className="git-repo" data-state={state}>
        {!remote ? (
          <>
            This repo has no remote on GitHub or GitLab, so features stay in the repo and nothing is
            pushed.
          </>
        ) : (
          <>
            <code>{remote.project_path}</code> on {HOSTS[remote.provider].name}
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
              void load();
            }}
            cancel={open === h.provider ? () => setOpen(null) : null}
          />
        ))}
      {connected.length > 0 && (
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
          <p className="note">luxebots looks for merged requests every {data.poll_interval_s} s.</p>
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
      )}
      <TabStatus error={error} loading={false} reply={reply} />
    </details>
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
    <details className="card">
      <summary>
        <h3>Keys &amp; tokens</h3>
      </summary>
      {data && (
        <>
          <p className="note">
            In <code>secrets.json</code> in luxebots' home (plain text, closed to other accounts),
            or from the shell: <code>luxebots secret list|set|drop</code>.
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
    </details>
  );
}
