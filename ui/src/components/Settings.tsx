import { type ReactNode, useEffect } from "react";
import { useTablist } from "../shared.tsx";
import type { Connections as Conns } from "../../../src/core/wire.ts";
import { TABS, TAB_NAMES, type SettingsTab } from "../types.ts";
import { useFloat } from "../useFloat.ts";
import Icon from "./Icon.tsx";

const SIZE = { w: 620, h: 560 };

/** A small window over the page: its tabs and a Close button in the head it is dragged by, its corner to resize it (`useFloat`);
 *  on a `narrow` screen it covers the panes. Closes with its button or Escape. `conns` null (company server) hides Connections. `children` draws the open tab
 *  (the one this window shows, which is not always `tab`: a tab the server does not offer falls to the first). A tab loads when opened. */
export default function Settings(p: {
  tab: SettingsTab;
  setTab: (t: SettingsTab) => void;
  close: () => void;
  conns: Conns | null;
  gone: readonly SettingsTab[];
  narrow: boolean;
  children: (tab: SettingsTab) => ReactNode;
}) {
  const { close } = p;
  const float = useFloat("settings-box", SIZE, p.narrow);
  useEffect(() => {
    // Escape closes the innermost thing first: a popover (`useDismiss`), the chat's input and a command box handle it
    // and mark it (`preventDefault`) before it bubbles here; the window closes only on a key nobody took.
    const away = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    window.addEventListener("keydown", away);
    return () => window.removeEventListener("keydown", away);
  }, [close]);
  const shown = TABS.filter((t) => !p.gone.includes(t) && (t !== "connections" || p.conns));
  const tab = shown.includes(p.tab) ? p.tab : shown[0];
  const tabId = (t: SettingsTab) => `tab-${t}`;
  const tabs = useTablist(shown, tab, p.setTab, tabId);
  // on open: into the window
  const { ref } = tabs;
  useEffect(() => ref.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus(), [ref]);
  return (
    <section className="settings" role="dialog" aria-label="Settings" ref={float.ref}>
      <header {...float.grip}>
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
        <button type="button" className="ib" title="Close" aria-label="Close" onClick={p.close}>
          <Icon name="x" />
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
