import { useRef, useState } from "react";
import { useDismiss } from "./Bell";
import Icon from "./Icon";
import { INBOX, ROUTINES, type Chat } from "./types";

const NAMES: Record<string, string> = { [INBOX]: "Inbox", [ROUTINES]: "Routines" };

export const ago = (t: number) => {
  const s = Math.max(0, Date.now() / 1000 - t);
  return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
};

/** What the ⋯ menu sends into the open chat, as if typed there (`sure`: asks first). */
const MENU = [
  { label: "New session", text: "/new" },
  { label: "Compact", text: "/compact" },
  { label: "Clear history", text: "/clear", sure: "Clear this chat's history and context? Its cost stays." },
  { label: "Save as skill", text: "/learn" },
] as const;

/** Chat picker: every web / VS Code conversation as one compact select, a new-chat button, and the ⋯ menu of the open
 *  chat: each item goes through `onSend` like text typed in that chat. */
export default function ChatList(p: { chats: Chat[]; selected: string; onSelect: (id: string) => void; onNew: () => void; onSend: (text: string) => void }) {
  const [menu, setMenu] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(menu, box, () => setMenu(false));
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
      <div className="bell" ref={box}>
        <button title="This chat" aria-label="Chat menu" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          <Icon name="ellipsis" />
        </button>
        {menu && (
          <div className="bell-pop menu">
            <ul className="bell-list" role="menu">
              {MENU.map((m) => (
                <li key={m.text} role="none">
                  <button
                    role="menuitem"
                    onClick={() => {
                      setMenu(false);
                      if (!("sure" in m) || confirm(m.sure)) p.onSend(m.text);
                    }}
                  >
                    <span>{m.label}</span>
                    <small>{m.text}</small>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
