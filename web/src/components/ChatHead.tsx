import { useCallback, useRef, useState } from "react";
import { chatName, exportHref, sourceLabel } from "../chats.ts";
import { money } from "../fmt.ts";
import Icon from "./Icon.tsx";
import { ago, useDismiss, useMenuKeys } from "../shared.tsx";
import type { Chat } from "../../../src/core/wire.ts";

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

/** The head of the Chat pane: the open chat's title, and the ⋯ menu of that chat (each item goes through `onSend` like
 *  text typed in it). While the Chats pane is not on screen the title is a select of every chat and New chat is a
 *  button here (`list`: the Chats pane is there to do both). */
export default function ChatHead(p: {
  chats: Chat[];
  selected: string;
  list: boolean;
  /** the server's admin: the only one who may keep an export's secrets and personal data */
  admin: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
  onSend: (text: string) => void;
}) {
  const [menu, setMenu] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [format, setFormat] = useState<"md" | "html">("md");
  const [raw, setRaw] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const shut = useCallback(() => {
    setMenu(false);
    setExporting(false);
    setRaw(false); // keeping secrets is asked for each time
    button.current?.focus();
  }, []);
  useDismiss(menu, box, shut);
  const keys = useMenuKeys(menu, shut);
  // A brand-new chat is not on the server until its first message.
  const rows: Chat[] = p.chats.some((c) => c.id === p.selected)
    ? p.chats
    : [
        {
          id: p.selected,
          title: "New chat",
          updated: Date.now() / 1000,
          cost_usd: 0,
          source: "web",
          running: false,
        },
        ...p.chats,
      ];
  const current = rows.find((c) => c.id === p.selected);
  return (
    <div className="chat-head">
      {p.list ? (
        <h2 className="chat-title" title={current ? chatName(current) : ""}>
          {current ? chatName(current) : ""}
        </h2>
      ) : (
        <div className="chat-pick">
          <select
            value={p.selected}
            onChange={(e) => p.onSelect(e.target.value)}
            title="Chat"
            aria-label="Chat"
          >
            {rows.map((c) => (
              <option
                key={c.id}
                value={c.id}
                title={[
                  sourceLabel(c.source),
                  c.updated ? ago(c.updated) : "",
                  money(c.cost_usd, 2),
                ]
                  .filter(Boolean)
                  .join(", ")}
              >
                {chatName(c)}
              </option>
            ))}
          </select>
          <Icon name="chevron-down" />
        </div>
      )}
      {!p.list && (
        <button type="button" title="New chat" aria-label="New chat" onClick={p.onNew}>
          <Icon name="plus" />
        </button>
      )}
      <div className="pop" ref={box}>
        <button
          ref={button}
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
          <div className="pop-panel menu" role="menu" aria-label="This chat" {...keys}>
            <ul className="pop-list" role="none">
              {MENU.map((m) => (
                <li key={m.text} role="none">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      shut();
                      if (!("sure" in m) || confirm(m.sure)) p.onSend(m.text);
                    }}
                  >
                    <span>{m.label}</span>
                    <small>{m.text}</small>
                  </button>
                </li>
              ))}
              <li role="none">
                <button
                  type="button"
                  role="menuitem"
                  aria-expanded={exporting}
                  onClick={() => setExporting(!exporting)}
                >
                  <span>Export…</span>
                  <small>/export</small>
                </button>
              </li>
              {exporting && (
                <li className="export" role="none">
                  <label>
                    Format
                    <select
                      value={format}
                      onChange={(e) => setFormat(e.target.value === "html" ? "html" : "md")}
                    >
                      <option value="md">Markdown</option>
                      <option value="html">HTML page</option>
                    </select>
                  </label>
                  {p.admin && (
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={raw}
                        onChange={(e) => setRaw(e.target.checked)}
                      />
                      Keep secrets and personal data
                    </label>
                  )}
                  {raw && (
                    <p className="export-warn" role="alert">
                      Not redacted: the file may hold keys, tokens, addresses and phone numbers.
                      Keep it to yourself.
                    </p>
                  )}
                  <a
                    role="menuitem"
                    href={exportHref(p.selected, format, raw)}
                    download
                    onClick={() => setTimeout(shut)} // after the click has started the download
                  >
                    Download
                  </a>
                  <small>
                    Redaction lowers the risk, it is no guarantee: read the file before you share
                    it.
                  </small>
                </li>
              )}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
