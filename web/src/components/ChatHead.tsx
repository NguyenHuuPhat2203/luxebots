import { useCallback, useRef, useState } from "react";
import { exportHref } from "../chats.ts";
import Icon from "./Icon.tsx";
import { useDismiss, useMenuKeys } from "../shared.tsx";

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

/** The head of the Chat pane: the open chat's title, who works on it and where (`about`), Stop while its turn runs, the
 *  button of the tools beside the chat, and the ⋯ menu (each item goes through `onSend` like text typed in the chat). */
export default function ChatHead(p: {
  title: string;
  about: string;
  selected: string;
  /** the tools beside the chat are on screen */
  tools: boolean;
  onTools: () => void;
  onStop: (() => void) | null; // null: no turn runs
  /** the server's admin: the only one who may keep an export's secrets and personal data */
  admin: boolean;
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
  return (
    <div className="chat-head">
      <div className="chat-title">
        <h1 title={p.title}>{p.title}</h1>
        <small>{p.about}</small>
      </div>
      {p.onStop && (
        <button type="button" onClick={p.onStop}>
          Stop
        </button>
      )}
      <button
        type="button"
        className="ib"
        title={"Team, changes and preview (Ctrl+\\)"}
        aria-label="Tools beside the chat"
        aria-pressed={p.tools}
        onClick={p.onTools}
      >
        <Icon name="panel-right" />
      </button>
      <div className="pop" ref={box}>
        <button
          ref={button}
          type="button"
          className="ib"
          title="More"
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
