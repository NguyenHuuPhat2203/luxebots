import type { ReactNode } from "react";
import type { Connections } from "../../../src/core/wire.ts";
import type { SettingsTab } from "../types.ts";
import Account from "./Account.tsx";
import ConnectionsTab from "./Connections.tsx";
import Models from "./Models.tsx";
import Routines from "./Routines.tsx";
import Scorecard from "./Scorecard.tsx";

type SettingsContentProps = {
  conns: Connections | null;
  reload: () => void;
  onFlows: () => void;
  fetchInbox: () => void;
  retroApply: (proposal: number) => void;
};

const TAB_CONTENT: Record<SettingsTab, (props: SettingsContentProps) => ReactNode> = {
  account: (): ReactNode => <Account />,
  models: ({ onFlows }: SettingsContentProps): ReactNode => <Models onFlows={onFlows} />,
  connections: ({ conns, reload, fetchInbox }: SettingsContentProps): ReactNode =>
    conns && <ConnectionsTab conns={conns} reload={reload} fetchInbox={fetchInbox} />,
  routines: (): ReactNode => <Routines />,
  scorecard: ({ retroApply }: SettingsContentProps): ReactNode => (
    <Scorecard onApply={retroApply} />
  ),
};

type SettingsPanelProps = SettingsContentProps & { tab: SettingsTab };

export default function SettingsPanel({ tab, ...content }: SettingsPanelProps): ReactNode {
  return TAB_CONTENT[tab](content);
}
