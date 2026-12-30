import type { ReactNode } from "react";
import type { Connections } from "../../../src/core/wire.ts";
import type { SettingsTab } from "../types.ts";
import Account from "./Account.tsx";
import ConnectionsTab from "./Connections.tsx";
import Models from "./Models.tsx";
import Routines from "./Routines.tsx";
import Scorecard from "./Scorecard.tsx";

type SettingsContentProps = {
  connections: Connections | null;
  reload: () => void;
  onFlows: () => void;
  fetchInbox: () => void;
  retroApply: (proposal: number) => void;
};

const TAB_CONTENT: Record<SettingsTab, (props: SettingsContentProps) => ReactNode> = {
  account: (): ReactNode => <Account />,
  models: ({ onFlows }: SettingsContentProps): ReactNode => <Models onFlows={onFlows} />,
  connections: ({ connections, reload, fetchInbox }: SettingsContentProps): ReactNode =>
    connections && (
      <ConnectionsTab connections={connections} reload={reload} fetchInbox={fetchInbox} />
    ),
  routines: (): ReactNode => <Routines />,
  scorecard: ({ retroApply }: SettingsContentProps): ReactNode => (
    <Scorecard onApply={retroApply} />
  ),
};

type SettingsPanelProps = SettingsContentProps & { tab: SettingsTab };

export default function SettingsPanel({ tab, ...content }: SettingsPanelProps): ReactNode {
  return TAB_CONTENT[tab](content);
}
