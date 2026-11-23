import { useRef, useState } from "react";
import Icon from "./Icon";
import { ago, useDismiss } from "./shared";
import type { Chat } from "../../src/wire.ts";
import { INBOX, ROUTINES } from "./types";

const NAMES: Record<string, string> = { [INBOX]: "Inbox", [ROUTINES]: "Routines" };

/** What the ⋯ menu sends into the open chat, as if typed there (`sure`: asks first). */
const MENU = [
  { label: "New session", text: "/new" },
  { label: "Compact", text: "/compact" },
  {
    label: "Clear history",
    text: "/clear",
    sure: "Clear this chat's history and context? Its cost stays.",
  },
  { label: "Save as skill", text: "/learn" },
] as const;

/** Chat picker: every web / VS Code conversation as one compact select, a new-chat button, and the ⋯ menu of the open
 *  chat: each item goes through `onSend` like text typed in that chat. */
export default function ChatList(p: {
  chats: Chat[];
  selected: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  onSend: (text: string) => void;
}) {
  const [menu, setMenu] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(menu, box, () => setMenu(false));
  // A brand-new chat is not on the server until its first message.
  const rows = p.chats.some((c) => c.id === p.selected)
    ? p.chats
    : [
        {
          id: p.selected,
          title: "New chat",
          updated: Date.now() / 1000,
          cost_usd: 0,
          source: "web" as const,
        },
        ...p.chats,
      ];
  return (
    <div className="chats">
      <div className="chat-pick">
        <select
          value={p.selected}
          onChange={(e) => p.onSelect(e.target.value)}
          title="Chat"
          aria-label="Chat"
        >
          {rows.map((c) => (
            <option key={c.id} value={c.id}>
              {[
                NAMES[c.id] ?? (c.title || (c.id ? "Untitled" : "Web")).slice(0, 28),
                c.source,
                c.updated ? ago(c.updated) : "",
                `$${c.cost_usd.toFixed(2)}`,
              ]
                .filter(Boolean)
                .join(", ")}
            </option>
          ))}
        </select>
        <Icon name="chevron-down" />
      </div>
      <button type="button" title="New chat" aria-label="New chat" onClick={p.onNew}>
        <Icon name="plus" />
      </button>
      <div className="pop" ref={box}>
        <button
          type="button"
          title="This chat"
          aria-label="Chat menu"
          aria-haspopup="menu"
          aria-expanded={menu}
          onClick={() => setMenu(!menu)}
        >
          <Icon name="ellipsis" />
        </button>
        {menu && (
          <div className="pop-panel menu">
            {/* biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the menu pattern on a list; each item is a real button */}
            <ul className="pop-list" role="menu">
              {MENU.map((m) => (
                <li key={m.text} role="none">
                  <button
                    type="button"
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
