import { type ReactNode, useEffect } from "react";
import { useTablist } from "./shared";
import type { Connections as Conns } from "../../src/wire.ts";
import { TABS, TAB_NAMES, type Tab } from "./types";

/** The sheet over the stage (the chat on the right stays usable): its tabs and a Close button.
 *  Closes with its button or Escape. `conns` null (company server) hides Connections. `children` draws the open tab
 *  (the one this sheet shows, which is not always `tab`: a tab the server does not offer falls to the first). A tab loads when opened. */
export default function Settings(p: {
  tab: Tab;
  setTab: (t: Tab) => void;
  close: () => void;
  conns: Conns | null;
  gone: readonly Tab[];
  children: (tab: Tab) => ReactNode;
}) {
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
  const tabId = (t: Tab) => `tab-${t}`;
  const tabs = useTablist(shown, tab, p.setTab, tabId);
  // on open: into the sheet
  const { ref } = tabs;
  useEffect(() => ref.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus(), [ref]);
  return (
    <section className="settings" role="dialog" aria-label="Settings">
      <header>
        <h2>Settings</h2>
        <div role="tablist" {...tabs}>
          {shown.map((t) => (
            <button
              type="button"
              key={t}
              id={tabId(t)}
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
        aria-labelledby={tabId(tab)}
      >
        {p.children(tab)}
      </div>
    </section>
  );
}
