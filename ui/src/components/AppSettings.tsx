import type { ReactNode } from "react";
import { INBOX, type SettingsTab } from "../types";
import type { AppModel } from "../useAppModel";
import Settings from "./Settings.tsx";
import SettingsPanel from "./SettingsPanel.tsx";

type AppSettingsProps = { app: AppModel; sheet: SettingsTab };

export default function AppSettings({ app, sheet }: AppSettingsProps): ReactNode {
  const { workspace, conversation, settings } = app;
  const { feed, conns, nav, panes } = workspace;
  const { send } = conversation.sending;
  const fetchInbox = (): void => {
    void send("/inbox", INBOX);
    nav.setSelected(INBOX);
  };
  return (
    <Settings
      tab={sheet}
      setTab={settings.setSheet}
      close={settings.closeSheet}
      conns={conns}
      gone={settings.hidden}
      narrow={panes.narrow}
    >
      {(tab: SettingsTab): ReactNode => (
        <SettingsPanel
          tab={tab}
          conns={conns}
          reload={feed.loadConns}
          onFlows={conversation.flowsMoved}
          fetchInbox={fetchInbox}
          retroApply={(proposal: number): void => void send(`/retro apply ${proposal}`)}
        />
      )}
    </Settings>
  );
}
