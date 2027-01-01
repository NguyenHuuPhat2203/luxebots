import type { ReactNode } from "react";
import type { Connections as Conns } from "../../../src/core/wire.ts";
import type { Tab } from "../types";
import Account from "./Account";
import Connections from "./Connections";
import Models from "./Models";
import Routines from "./Routines";
import Scorecard from "./Scorecard";

/** What App gives the tabs of the Settings sheet: `onFlows` (the flow changed: gates come or go, so the slips and the
 *  features are asked again), `fetchInbox` (run `/inbox` in the Inbox chat), `retroApply` (the open chat's developer
 *  applies a proposal of the scorecard). Connections show only when the server offers them (`conns`). */
type Props = {
  conns: Conns | null;
  personal: boolean;
  reload: () => void;
  onFlows: () => void;
  fetchInbox: () => void;
  retroApply: (n: number) => void;
};

/** Each tab's content: a missing tab is a compile error. */
const TABS: Record<Tab, (p: Props) => ReactNode> = {
  account: () => <Account />,
  models: (p) => <Models onFlows={p.onFlows} />,
  connections: (p) =>
    p.conns && (
      <Connections
        conns={p.conns}
        personal={p.personal}
        reload={p.reload}
        fetchInbox={p.fetchInbox}
      />
    ),
  routines: () => <Routines />,
  scorecard: (p) => <Scorecard apply={p.retroApply} />,
};

/** The open tab of the Settings sheet. */
export default function SettingsPanel(p: Props & { tab: Tab }) {
  return TABS[p.tab](p);
}
