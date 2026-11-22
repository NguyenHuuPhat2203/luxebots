import { useEffect, useRef } from "react";
import Account from "./Account";
import Connections from "./Connections";
import Models from "./Models";
import Routines from "./Routines";
import Scorecard from "./Scorecard";
import type { Connections as Conns } from "../../src/wire.ts";
import { TABS, TAB_NAMES, type Tab } from "./types";

/** The sheet over the stage (the chat on the right stays usable): Account, Models, Connections, Routines, Scorecard.
 *  Closes with its button or Escape. `conns` null (company server) hides Connections. A tab loads when opened. */
export default function Settings(p: {
  tab: Tab;
  setTab: (t: Tab) => void;
  close: () => void;
  conns: Conns | null;
  gone: readonly Tab[];
  reloadConns: () => void;
  fetchInbox: () => void;
  apply: (n: number) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => list.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus(), []); // on open: into the sheet
  const { close } = p;
  useEffect(() => {
    // Escape closes the innermost thing first: a popover (`useDismiss`), the chat's input and a command box handle it
    // and mark it (`preventDefault`) before it bubbles here; the sheet closes only on a key nobody took.
    const away = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    window.addEventListener("keydown", away);
    return () => window.removeEventListener("keydown", away);
  }, [close]);
  const shown = TABS.filter((t) => !p.gone.includes(t) && (t !== "connections" || p.conns));
  const tab = shown.includes(p.tab) ? p.tab : shown[0];
  return (
    <section className="settings" role="dialog" aria-label="Settings">
      <header>
        <h2>Settings</h2>
        <div
          role="tablist"
          ref={list}
          onKeyDown={(e) => {
            const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
            if (!step) return;
            e.preventDefault();
            const next = shown[(shown.indexOf(tab) + step + shown.length) % shown.length];
            p.setTab(next);
            list.current?.querySelector<HTMLElement>(`#tab-${next}`)?.focus();
          }}
        >
          {shown.map((t) => (
            <button
              type="button"
              key={t}
              id={`tab-${t}`}
              role="tab"
              aria-selected={t === tab}
              aria-controls="settings-panel"
              tabIndex={t === tab ? 0 : -1}
              onClick={() => p.setTab(t)}
            >
              {TAB_NAMES[t]}
            </button>
          ))}
        </div>
        <button type="button" onClick={p.close}>
          Close
        </button>
      </header>
      <div
        className="settings-body"
        id="settings-panel"
        role="tabpanel"
        aria-labelledby={`tab-${tab}`}
      >
        {tab === "account" && <Account />}
        {tab === "models" && <Models />}
        {tab === "connections" && p.conns && (
          <Connections conns={p.conns} reload={p.reloadConns} fetchInbox={p.fetchInbox} />
        )}
        {tab === "routines" && <Routines />}
        {tab === "scorecard" && <Scorecard apply={p.apply} />}
      </div>
    </section>
  );
}
