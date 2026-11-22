import { useEffect, useRef, useState } from "react";
import { useDismiss } from "./Bell";
import { ago } from "./ChatList";
import Icon from "./Icon";
import type { Connections as Conns, Status } from "./types";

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

/** The chat apps luxebots talks through, as a popover next to Memory: each card connects a bot
 *  (the token goes only to POST /api/connections/<app> and is cleared at once), shows how to
 *  reach it, and lists who waits for the owner's Allow and who can talk. `conns` is App's copy
 *  of GET /api/connections; while open the panel asks `reload` every 2 s. Every button runs
 *  the same `/<app> <command>` the chat command does. */
export default function Connections(p: { conns: Conns; open: boolean; setOpen: (open: boolean) => void; reload: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [replies, setReplies] = useState<Record<string, string>>({});
  useDismiss(p.open, box, () => p.setOpen(false));
  useEffect(() => {
    if (!p.open) return;
    const t = setInterval(p.reload, 2000);
    return () => clearInterval(t);
  }, [p.open, p.reload]);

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

  const waiting = p.conns.telegram.requests.length + p.conns.discord.requests.length;
  return (
    <div className="bell" ref={box}>
      <button
        title="Connect Telegram and Discord"
        aria-label={waiting ? `Connections, ${waiting} waiting` : "Connections"}
        aria-expanded={p.open}
        onClick={() => p.setOpen(!p.open)}
      >
        <Icon name="plug" />
        {waiting > 0 && <b>{waiting > 9 ? "9+" : waiting}</b>}
      </button>
      {p.open && (
        <div className="bell-pop connections">
          <p className="pop-note">Chat with the team from Telegram or Discord DMs. Strangers who write to the bot wait here until you allow them.</p>
          {card(p.conns.telegram)}
          {card(p.conns.discord)}
        </div>
      )}
    </div>
  );
}
