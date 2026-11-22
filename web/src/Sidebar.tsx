import { memo, useEffect, useState } from "react";
import Bell from "./Bell";
import Connections from "./Connections";
import Icon from "./Icon";
import Memory from "./Memory";
import Search from "./Search";
import type { Chat, Connections as Conns, Feature, Msg, RateLimit } from "./types";

type Theme = "dark" | "light";
/** Bright unless the human picked dark with the toggle (the older "theme" key was written on every
 *  load, so it never recorded a choice). */
export const initialTheme = (): Theme => (localStorage.getItem("theme-pick") as Theme | null) ?? "light";

/** What GET /api/status says about the requester: the project their UI shows, the ones they
 *  can switch to, and (company server) who they are; `user: ""` is a personal install. */
export type Me = { repo: string; repos: string[]; user: string };

/** Head of the chat panel: the wordmark, search, the agents' memory, the chat-app connections, the bell, who is signed
 *  in, the repo picker, the quota. For the bell: `subscribe` = the raw event feed (it listens
 *  for notes), `features` and `selected` (the chat on screen) = what it sorts into its tabs,
 *  `onChat` opens a chat, `onGate` brings a waiting gate to the front. Search: `chats` name
 *  the hits' places, `onHit` opens one. Connections: `conns` = GET /api/connections (`null`
 *  hides the button), `connOpen` / `setConnOpen` the panel, `reload` asks again. */
function Sidebar(p: {
  rate: RateLimit | null;
  me: Me | null;
  subscribe: (fn: (m: Msg) => void) => () => void;
  features: Feature[];
  selected: string;
  onChat: (chat: string) => void;
  onGate: (f: Feature) => void;
  chats: Chat[];
  onHit: (chat: string, id: number) => void;
  conns: Conns | null;
  connOpen: boolean;
  setConnOpen: (open: boolean) => void;
  reload: () => void;
}) {
  const switchRepo = (repo: string) =>
    fetch("/api/project", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ repo }) });
  const signOut = () => fetch("/api/session", { method: "DELETE" }).then(() => location.reload());
  const [theme, setTheme] = useState<Theme>(initialTheme);
  useEffect(() => void (document.documentElement.dataset.theme = theme), [theme]);
  const flip = () => {
    const next = theme === "dark" ? "light" : "dark";
    localStorage.setItem("theme-pick", next);
    setTheme(next);
  };
  return (
    <header className="panel-head">
      <div className="panel-top">
        <h1>luxebots</h1>
        <Search chats={p.chats} features={p.features} open={p.onHit} />
        <Memory />
        {p.conns && <Connections conns={p.conns} open={p.connOpen} setOpen={p.setConnOpen} reload={p.reload} />}
        <Bell subscribe={p.subscribe} features={p.features} selected={p.selected} onChat={p.onChat} onGate={p.onGate} conns={p.conns} onRequest={() => p.setConnOpen(true)} />
        <button title={theme === "dark" ? "Switch to light" : "Switch to dark"} onClick={flip}>
          <Icon name={theme === "dark" ? "sun" : "moon"} />
        </button>
      </div>
      {p.me?.user && (
        <div className="who">
          <span>{p.me.user}</span>
          <button onClick={signOut}>Sign out</button>
        </div>
      )}
      {p.me && (p.me.repo || p.me.repos.length > 0) && (
        <label className="channel repo" title={p.me.repo}>
          <select value={p.me.repo} onChange={(e) => switchRepo(e.target.value)}>
            {!p.me.repo && <option value="">Pick a workspace</option>}
            {p.me.repos.map((r) => (
              <option key={r} value={r}>{r.replace(/^.*[\\/]/, "")}</option>
            ))}
          </select>
        </label>
      )}
      {p.rate && (
        <div className={"quota q-" + p.rate.status} title={p.rate.resets_at ? `Resets ${new Date(p.rate.resets_at * 1000).toLocaleTimeString()}` : ""}>
          <span>Quota, {p.rate.type?.replace("_", " ")}</span>
          <span>{p.rate.utilization != null ? `${Math.round(p.rate.utilization * 100)}%` : p.rate.status}</span>
          <div className="bar"><div style={{ width: `${Math.round((p.rate.utilization ?? (p.rate.status === "rejected" ? 1 : 0)) * 100)}%` }} /></div>
        </div>
      )}
    </header>
  );
}
export default memo(Sidebar);
