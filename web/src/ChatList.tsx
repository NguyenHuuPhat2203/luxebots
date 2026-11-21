import { INBOX, ROUTINES, type Chat } from "./types";

const NAMES: Record<string, string> = { [INBOX]: "Inbox", [ROUTINES]: "Routines" };

export const ago = (t: number) => {
  const s = Math.max(0, Date.now() / 1000 - t);
  return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
};

/** Chat picker: every web / VS Code conversation as one compact select, plus a new-chat button. */
export default function ChatList(p: { chats: Chat[]; selected: string; onSelect: (id: string) => void; onNew: () => void }) {
  // A brand-new chat is not on the server until its first message.
  const rows = p.chats.some((c) => c.id === p.selected) ? p.chats : [{ id: p.selected, title: "New chat", updated: Date.now() / 1000, cost_usd: 0, source: "web" as const }, ...p.chats];
  return (
    <div className="chats">
      <select value={p.selected} onChange={(e) => p.onSelect(e.target.value)} title="Chat">
        {rows.map((c) => (
          <option key={c.id} value={c.id}>
            {[NAMES[c.id] ?? (c.title || (c.id ? "Untitled" : "Web")).slice(0, 28), c.source, c.updated ? ago(c.updated) : "", `$${c.cost_usd.toFixed(2)}`].filter(Boolean).join(" · ")}
          </option>
        ))}
      </select>
      <button onClick={p.onNew}>+ New chat</button>
    </div>
  );
}
