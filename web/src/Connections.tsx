import { useEffect, useState } from "react";
import { ago } from "./ChatList";
import { useLock, useResource, useRun } from "./shared";
import type { Connections as Conns, Inbox, Status } from "./types";

const APPS = {
  telegram: {
    title: "Telegram",
    steps: [
      <>Open <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a> in Telegram and send <code>/newbot</code>.</>,
      <>Copy the token it gives you and paste it below.</>,
    ],
  },
  discord: {
    title: "Discord",
    steps: [
      <>Open the <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">Developer Portal</a> and make a New Application.</>,
      <>Bot, then Reset Token: copy it and paste it below. No privileged intent or Interactions Endpoint URL is needed.</>,
    ],
  },
} as const;

/** The Connections tab: each chat app card connects a bot (the token goes only to POST /api/connections/<app> and
 *  is cleared at once), shows how to reach it, and lists who waits for the owner's Allow and who can talk; then the
 *  Outlook inbox card. `conns` is App's copy of GET /api/connections; while the tab is open it asks `reload` every
 *  2 s. Every button runs the same `/<app> <command>` the chat command does. `fetchInbox` sends `/inbox` into the
 *  Inbox chat and opens it. */
export default function Connections(p: { conns: Conns; reload: () => void; fetchInbox: () => void }) {
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [replies, setReplies] = useState<Record<string, string>>({});
  useEffect(() => {
    const t = setInterval(p.reload, 2000);
    return () => clearInterval(t);
  }, [p.reload]);

  const run = async (app: string, command: string) => {
    let reply: string;
    try {
      const r = await fetch(`/api/connections/${app}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ command }) });
      reply = r.ok ? (await r.json()).reply : `error ${r.status}`;
    } catch {
      reply = "The server did not answer.";
    }
    setReplies((prev) => ({ ...prev, [app]: reply }));
    p.reload();
  };
  const connect = (app: string) => {
    const token = (tokens[app] ?? "").trim();
    if (!token) return;
    setTokens((prev) => ({ ...prev, [app]: "" }));
    run(app, `token ${token}`);
  };

  const card = (s: Status) => {
    const a = APPS[s.app];
    const reply = replies[s.app] && <p className="conn-reply">{replies[s.app]}</p>;
    if (!s.connected)
      return (
        <section key={s.app} className="conn">
          <h3>{a.title}</h3>
          <ol>{a.steps.map((step, i) => <li key={i}>{step}</li>)}</ol>
          <form onSubmit={(e) => { e.preventDefault(); connect(s.app); }}>
            <input type="password" autoComplete="off" placeholder="Bot token" aria-label={`${a.title} bot token`} value={tokens[s.app] ?? ""} onChange={(e) => setTokens({ ...tokens, [s.app]: e.target.value })} />
            <button className="primary" type="submit">Connect</button>
          </form>
          {reply}
        </section>
      );
    return (
      <section key={s.app} className="conn">
        <h3>{a.title} {s.name && <small>@{s.name}</small>}<small>{s.error ? `error: ${s.error}` : s.on ? "on" : "off"}</small></h3>
        <p className="conn-reach">
          How to reach:{" "}
          {s.link ? <a href={s.link} target="_blank" rel="noreferrer">{s.link}</a> : "not known yet"}
          {s.app === "discord" && " Invite the bot to a server you are in, open its profile there, and message it."}
        </p>
        <label><input type="checkbox" checked={s.on} onChange={(e) => run(s.app, e.target.checked ? "on" : "off")} /> Bot</label>
        <label><input type="checkbox" checked={s.reports} onChange={(e) => run(s.app, `reports ${e.target.checked ? "on" : "off"}`)} /> Reports</label>
        <h4>Waiting for you</h4>
        <ul className="conn-list">
          {s.requests.length === 0 && <li className="none">Nobody is waiting.</li>}
          {s.requests.map((r) => (
            <li key={r.id}>
              <span>{r.name}</span>
              <small>{r.text}</small>
              <time>{ago(r.at)}</time>
              <div>
                <button onClick={() => run(s.app, `ignore ${r.id}`)}>Ignore</button>
                <button className="primary" onClick={() => run(s.app, `allow ${r.id}`)}>Allow</button>
              </div>
            </li>
          ))}
        </ul>
        <h4>Can talk</h4>
        <ul className="conn-list">
          {s.allow.length === 0 && <li className="none">Nobody yet.</li>}
          {s.allow.map((u) => (
            <li key={u.id}>
              <span>{u.name || u.id}</span>
              <small>{u.id}</small>
              <div><button onClick={() => run(s.app, `deny ${u.id}`)}>Remove</button></div>
            </li>
          ))}
        </ul>
        {reply}
        <button onClick={() => confirm(`Disconnect ${a.title}? Its users stay for the next token.`) && run(s.app, "disconnect")}>Disconnect</button>
      </section>
    );
  };

  return (
    <div className="tab">
      <p className="conn-reach">Chat with the team from Telegram or Discord DMs. Strangers who write to the bot wait here until you allow them.</p>
      {card(p.conns.telegram)}
      {card(p.conns.discord)}
      <InboxCard fetchInbox={p.fetchInbox} />
    </div>
  );
}

/** Outlook inbox: its state (never the Slack URL) and the `/inbox …` lines the chat takes, through POST /api/inbox. */
function InboxCard(p: { fetchInbox: () => void }) {
  const { data, error, load } = useResource<Inbox>("/api/inbox", 2000);
  const { busy, reply, run, label } = useRun("/api/inbox", load);
  const [ids, setIds] = useState({ client: "", tenant: "" });
  const [skip, setSkip] = useState("");
  const [keep, setKeep] = useState("");
  const [url, setUrl] = useState("");
  const [locked, lock] = useLock();
  const source = !data ? "" : data.source === "graph" ? "Microsoft" : data.source === "mock" ? "mock" : "not set up";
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
    <section className="conn">
      <h3>Outlook inbox {data && <small>{source}{data.source && !data.on ? ", off" : ""}</small>}</h3>
      {error && <p className="conn-reply">{error}</p>}
      {data && (
        <>
          <dl className="facts">
            {data.owner && <><dt>Mailbox</dt><dd>{data.owner}</dd></>}
            <dt>Digest</dt><dd>{data.digest_at}, checked every {Math.round(data.interval_s / 60)} min</dd>
            <dt>Keeps mail</dt><dd>{data.keep_days} days</dd>
            <dt>Slack</dt><dd>{data.slack ? "on" : "off"}</dd>
            <dt>Cost</dt><dd>${data.cost_usd.toFixed(3)}</dd>
          </dl>
          <div className="row">
            <button disabled={!!busy} onClick={() => run("/inbox mock", "mock")}>{label("mock", "Use mock")}</button>
            <button disabled={!!busy} onClick={() => run("/inbox login", "login")} title="Opens the browser on the machine that runs the server">{label("login", "Sign in")}</button>
            <button disabled={!!busy} onClick={() => run(data.on ? "/inbox off" : "/inbox on", "on")}>{label("on", data.on ? "Turn off" : "Turn on")}</button>
            <button className="primary" disabled={locked} onClick={() => { lock(); p.fetchInbox(); }}>Fetch now</button>
          </div>
          <form onSubmit={(e) => { e.preventDefault(); setup(); }}>
            <input autoComplete="off" placeholder="Client id" aria-label="Microsoft client id" value={ids.client} onChange={(e) => setIds({ ...ids, client: e.target.value })} />
            <input autoComplete="off" placeholder="Tenant id" aria-label="Microsoft tenant id" value={ids.tenant} onChange={(e) => setIds({ ...ids, tenant: e.target.value })} />
            <button type="submit" disabled={!!busy}>{label("setup", "Setup")}</button>
          </form>
          <h4>Skipped senders</h4>
          <ul className="conn-list">
            {data.skip.length === 0 && <li className="none">None.</li>}
            {data.skip.map((x) => (
              <li key={x}>
                <span>{x}</span>
                <div><button disabled={!!busy} onClick={() => run(`/inbox unskip ${x}`, `unskip ${x}`)}>{label(`unskip ${x}`, "Remove")}</button></div>
              </li>
            ))}
          </ul>
          <form onSubmit={(e) => { e.preventDefault(); addSkip(); }}>
            <input autoComplete="off" placeholder="Sender to skip" aria-label="Sender to skip" value={skip} onChange={(e) => setSkip(e.target.value)} />
            <button type="submit" disabled={!!busy}>{label("skip", "Skip")}</button>
          </form>
          <form onSubmit={(e) => { e.preventDefault(); setKeepDays(); }}>
            <input type="number" min={1} placeholder="Days to keep mail" aria-label="Days to keep mail" value={keep} onChange={(e) => setKeep(e.target.value)} />
            <button type="submit" disabled={!!busy}>{label("keep", "Keep")}</button>
          </form>
          <form onSubmit={(e) => { e.preventDefault(); slack(); }}>
            <input type="password" autoComplete="off" placeholder="Slack webhook URL" aria-label="Inbox Slack webhook" value={url} onChange={(e) => setUrl(e.target.value)} />
            <button type="submit" disabled={!!busy}>{label("slack", "Set Slack")}</button>
            {data.slack && <button type="button" disabled={!!busy} onClick={() => run("/inbox slack off", "slack")}>Off</button>}
          </form>
        </>
      )}
      {reply && <p className="conn-reply">{reply}</p>}
    </section>
  );
}
