import { type ReactNode, useEffect } from "react";
import type { Connections } from "../../../src/core/wire.ts";
import type { Room } from "../floating_window.ts";
import { useTablist } from "../shared.tsx";
import { type SettingsTab, TAB_NAMES, TABS } from "../types.ts";
import { useFloat } from "../useFloat.ts";
import Icon from "./Icon.tsx";

const FLOAT_SIZE: Room = { width: 620, height: 560 };

function tabDomId(tab: SettingsTab): string {
  return `tab-${tab}`;
}

function useCloseOnEscape(close: () => void): void {
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) close();
    };
    window.addEventListener("keydown", closeOnEscape);
    return (): void => window.removeEventListener("keydown", closeOnEscape);
  }, [close]);
}

type SettingsProps = {
  tab: SettingsTab;
  setTab: (tab: SettingsTab) => void;
  close: () => void;
  connections: Connections | null;
  hiddenTabs: readonly SettingsTab[];
  narrow: boolean;
  children: (tab: SettingsTab) => ReactNode;
};

export default function Settings({
  tab: chosenTab,
  setTab,
  close,
  connections,
  hiddenTabs,
  narrow,
  children,
}: SettingsProps): ReactNode {
  const float = useFloat("settings-box", FLOAT_SIZE, narrow);
  useCloseOnEscape(close);
  const shownTabs = TABS.filter(
    (tab) => !hiddenTabs.includes(tab) && (tab !== "connections" || connections),
  );
  const openTab = shownTabs.includes(chosenTab) ? chosenTab : shownTabs[0];
  const tabList = useTablist(shownTabs, openTab, setTab, tabDomId);
  const { ref: tabListRef } = tabList;
  useEffect(() => {
    tabListRef.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
  }, [tabListRef]);
  return (
    <section className="settings" role="dialog" aria-label="Settings" ref={float.ref}>
      <header {...float.grip}>
        <h2>Settings</h2>
        <div role="tablist" {...tabList}>
          {shownTabs.map(
            (tab): ReactNode => (
              <button
                type="button"
                key={tab}
                id={tabDomId(tab)}
                role="tab"
                aria-selected={tab === openTab}
                aria-controls="settings-panel"
                tabIndex={tab === openTab ? 0 : -1}
                onClick={(): void => setTab(tab)}
              >
                {TAB_NAMES[tab]}
              </button>
            ),
          )}
        </div>
        <button
          type="button"
          className="icon-button"
          title="Close"
          aria-label="Close"
          onClick={close}
        >
          <Icon name="x" />
        </button>
      </header>
      <div
        className="settings-body"
        id="settings-panel"
        role="tabpanel"
        aria-labelledby={tabDomId(openTab)}
      >
        {children(openTab)}
      </div>
    </section>
  );
}
