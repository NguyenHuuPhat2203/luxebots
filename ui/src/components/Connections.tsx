// The Connections tab: the chat apps, the inbox, git hosting, mobile access, MCP servers and the keys luxebots keeps, one card each.
import type { Connections as Conns } from "../../../src/core/wire.ts";
import AppCard from "./AppCard.tsx";
import GitCard from "./GitCard.tsx";
import InboxCard from "./InboxCard.tsx";
import McpCard from "./McpCard.tsx";
import MobileCard from "./MobileCard.tsx";
import SecretsCard from "./SecretsCard.tsx";

/** The Connections tab: each chat app card connects a bot, shows how to reach it, and lists who waits for the owner's
 *  Allow and who can talk; then the Inbox card. `conns` is App's copy of GET /api/connections; `personal` is true on
 *  personal installs (hides Mobile access on company servers). An open app card asks `reload` every 2 s, as every
 *  other card asks its own route while it is open. `fetchInbox` sends `/inbox` into the Inbox chat and opens it. */
export default function Connections(p: {
  conns: Conns;
  personal: boolean;
  reload: () => void;
  fetchInbox: () => void;
}) {
  return (
    <div className="tab">
      {Object.values(p.conns).map((s) => (
        <AppCard key={s.app} s={s} reload={p.reload} />
      ))}
      <InboxCard fetchInbox={p.fetchInbox} />
      <GitCard />
      {p.personal && <MobileCard />}
      <McpCard />
      <SecretsCard />
    </div>
  );
}
