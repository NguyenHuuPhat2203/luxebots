import { memo, useEffect, useState } from "react";
import Bell from "./Bell";
import Icon from "./Icon";
import Memory from "./Memory";
import Search from "./Search";
import { initialTheme, post, type Theme } from "./shared";
import type { Chat, Connections as Conns, FeatureSummary, RateLimit, StatusBody } from "../../src/wire.ts";
import type { Msg, Tab } from "./types";

/** What GET /api/status says about the requester: the project their UI shows, the ones they
 *  can switch to, and (company server) who they are; `user: ""` is a personal install. */
export type Me = Pick<StatusBody, "repo" | "repos" | "user">;

/** Head of the chat panel: the wordmark, search, the agents' memory, the chat-app connections, the settings, the bell, who is signed
 *  in, the repo picker, the quota. For the bell: `subscribe` = the raw event feed (it listens
 *  for notes), `features` and `selected` (the chat on screen) = what it sorts into its tabs,
 *  `onChat` opens a chat, `onGate` brings a waiting gate to the front. Search: `chats` name
 *  the hits' places, `onHit` opens one. `ping`: a bare /search or /memory (opens that popover).
 *  Connections: `conns` = GET /api/connections (`null` hides the plug, whose number counts who waits);
 *  the plug and the gear open the Settings sheet (`sheet`: its tab, `null` = shut) through `setSheet`, which the
 *  bell also uses (a stranger's request opens Connections), so it must be stable. */
function Sidebar(p: {
  rate: RateLimit | null;
  me: Me | null;
  subscribe: (fn: (m: Msg) => void) => () => void;
  features: FeatureSummary[];
  selected: string;
  onChat: (chat: string) => void;
  onGate: (f: FeatureSummary) => void;
  chats: Chat[];
  onHit: (chat: string, id: number) => void;
  conns: Conns | null;
  sheet: Tab | null;
  setSheet: (tab: Tab | null) => void;
  ping: { to: "search" | "memory" } | null;
}) {
  const switchRepo = (repo: string) => post("/api/project", { repo });
  const signOut = () => fetch("/api/session", { method: "DELETE" }).then(() => location.reload());
  const [theme, setTheme] = useState<Theme>(initialTheme);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const flip = () => {
    const next = theme === "dark" ? "light" : "dark";
    localStorage.setItem("theme-pick", next);
    setTheme(next);
  };
  const waiting = Object.values(p.conns ?? {}).reduce((n, s) => n + s.requests.length, 0);
  return (
    <header className="panel-head">
      <div className="panel-top">
        <h1>luxebots</h1>
        <Search chats={p.chats} features={p.features} open={p.onHit} ping={p.ping?.to === "search" ? p.ping : null} />
        <Memory ping={p.ping?.to === "memory" ? p.ping : null} />
        {p.conns && (
          <div className="bell">
            <button type="button"
              title="Connect the chat apps and the Outlook inbox"
              aria-label={waiting ? `Connections, ${waiting} waiting` : "Connections"}
              aria-expanded={p.sheet === "connections"}
              onClick={() => p.setSheet(p.sheet === "connections" ? null : "connections")}
            >
              <Icon name="plug" />
              {waiting > 0 && <b>{waiting > 9 ? "9+" : waiting}</b>}
            </button>
          </div>
        )}
        <div className="bell">
          <button type="button" title="Settings" aria-label="Settings" aria-expanded={p.sheet !== null} onClick={() => p.setSheet(p.sheet ? null : "account")}>
            <Icon name="settings" />
          </button>
        </div>
        <Bell subscribe={p.subscribe} features={p.features} selected={p.selected} onChat={p.onChat} onGate={p.onGate} conns={p.conns} setSheet={p.setSheet} />
        <button type="button" title={theme === "dark" ? "Switch to light" : "Switch to dark"} onClick={flip}>
          <Icon name={theme === "dark" ? "sun" : "moon"} />
        </button>
      </div>
      {p.me?.user && (
        <div className="who">
          <span>{p.me.user}</span>
          <button type="button" onClick={signOut}>Sign out</button>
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
        <div className={`quota q-${p.rate.status}`} title={p.rate.resets_at ? `Resets ${new Date(p.rate.resets_at * 1000).toLocaleTimeString()}` : ""}>
          <span>Quota, {p.rate.type?.replaceAll("_", " ")}</span>
          <span>{p.rate.utilization != null ? `${Math.round(p.rate.utilization * 100)}%` : p.rate.status}</span>
          <div className="bar"><div style={{ width: `${Math.round((p.rate.utilization ?? (p.rate.status === "rejected" ? 1 : 0)) * 100)}%` }} /></div>
        </div>
      )}
    </header>
  );
}
export default memo(Sidebar);
