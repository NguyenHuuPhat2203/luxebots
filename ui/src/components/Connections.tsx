import type { ReactNode } from "react";
import type { Connections as BotConnections } from "../../../src/core/wire.ts";
import AppCard from "./AppCard.tsx";
import GitCard from "./GitCard.tsx";
import InboxCard from "./InboxCard.tsx";
import McpCard from "./McpCard.tsx";
import MobileCard from "./MobileCard.tsx";
import SecretsCard from "./SecretsCard.tsx";

type ConnectionsProps = {
  connections: BotConnections;
  reload: () => void;
  fetchInbox: () => void;
};

export default function Connections({
  connections,
  reload,
  fetchInbox,
}: ConnectionsProps): ReactNode {
  return (
    <div className="tab">
      {Object.values(connections).map((bot) => (
        <AppCard key={bot.app} bot={bot} reload={reload} />
      ))}
      <InboxCard fetchInbox={fetchInbox} />
      <GitCard />
      <MobileCard />
      <McpCard />
      <SecretsCard />
    </div>
  );
}
