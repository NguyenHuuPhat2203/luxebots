import { useEffect, useState } from "react";
import Account from "./Account";
import Connections from "./Connections";
import Models from "./Models";
import Routines from "./Routines";
import Scorecard from "./Scorecard";
import { TABS, TAB_NAMES, type Connections as Conns, type Tab } from "./types";

/** What each tab asks the server first: 403 (not an admin) or 404 (not on a company server) hides the tab. */
const PROBE: Partial<Record<Tab, string>> = { account: "/api/account", models: "/api/settings", routines: "/api/routines" };

/** The sheet over the stage (the chat on the right stays usable): Account, Models, Connections, Routines, Scorecard.
 *  Closes with its button or Escape. `conns` null (company server) hides Connections. A tab loads when opened. */
export default function Settings(p: {
  tab: Tab;
  setTab: (t: Tab) => void;
  close: () => void;
  conns: Conns | null;
  reloadConns: () => void;
  fetchInbox: () => void;
  apply: (n: number) => void;
}) {
  const [gone, setGone] = useState<readonly Tab[]>([]);
  useEffect(() => {
    for (const [tab, url] of Object.entries(PROBE) as [Tab, string][])
      fetch(url).then((r) => (r.status === 403 || r.status === 404) && setGone((g) => [...g, tab])).catch(() => {});
  }, []);
  useEffect(() => {
    const away = (e: KeyboardEvent) => {
      // Escape in the chat's input belongs to the chat (it closes the palette)
      if (e.key === "Escape" && !e.defaultPrevented && !(e.target as Element | null)?.closest?.(".composer")) p.close();
    };
    document.addEventListener("keydown", away);
    return () => document.removeEventListener("keydown", away);
  }, [p.close]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = TABS.filter((t) => !gone.includes(t) && (t !== "connections" || p.conns));
  const tab = shown.includes(p.tab) ? p.tab : shown[0];
  return (
    <section className="settings" role="dialog" aria-label="Settings">
      <header>
        <h2>Settings</h2>
        <div role="tablist">
          {shown.map((t) => (
            <button key={t} role="tab" aria-selected={t === tab} onClick={() => p.setTab(t)}>{TAB_NAMES[t]}</button>
          ))}
        </div>
        <button onClick={p.close}>Close</button>
      </header>
      <div className="settings-body">
        {tab === "account" && <Account />}
        {tab === "models" && <Models />}
        {tab === "connections" && p.conns && <Connections conns={p.conns} reload={p.reloadConns} fetchInbox={p.fetchInbox} />}
        {tab === "routines" && <Routines />}
        {tab === "scorecard" && <Scorecard apply={p.apply} />}
      </div>
    </section>
  );
}
