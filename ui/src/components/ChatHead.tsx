import { useCallback, useRef, useState } from "react";
import type { CopyTo, CopyView } from "../../../src/core/wire.ts";
import { exportHref } from "../chats.ts";
import { waysOf } from "../slips.ts";
import Icon from "./Icon.tsx";
import { useDismiss, useMenuKeys } from "../shared.tsx";

const DISCARD =
  "Throw away this task's copy of the code? What you did not bring into your folder or push is lost.";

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

/** The head of the Chat pane: the open chat's title, who works on it and where (`about`), its request to merge, Stop
 *  while its turn runs, the button of the tools beside the chat, and the ⋯ menu: what can be done with the task's copy of
 *  the code (`copy`), then the chat's own items, each going through `onSend` like text typed in the chat. */
export default function ChatHead(p: {
  title: string;
  about: string;
  selected: string;
  /** the tools beside the chat are on screen */
  tools: boolean;
  /** what their button is called */
  toolsName: string;
  onTools: (() => void) | null; // null: it is not here
  onStop: (() => void) | null; // null: no turn runs
  /** the server's admin: the only one who may keep an export's secrets and personal data */
  admin: boolean;
  onSend: (text: string) => void;
  copy: CopyView | null; // null: the chat works in the project's folder
  onCopy: (to: CopyTo | "discard") => void;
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
        <small title={p.copy?.dir}>{p.about}</small>
      </div>
      {p.copy?.pr && (
        <a className="chat-pr" href={p.copy.pr.url} target="_blank" rel="noreferrer">
          <Icon name="git-branch" />
          {p.copy.pr.ref}
        </a>
      )}
      {p.onStop && (
        <button type="button" onClick={p.onStop}>
          Stop
        </button>
      )}
      {p.onTools && (
        <button
          type="button"
          className="ib named"
          title={"The tools beside the chat (Ctrl+\\)"}
          aria-label="Tools beside the chat"
          aria-pressed={p.tools}
          onClick={p.onTools}
        >
          <Icon name="panel-right" />
          <span>{p.toolsName}</span>
        </button>
      )}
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
              {p.copy &&
                waysOf(p.copy).map((w) => (
                  <li key={w.to} role="none">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        shut();
                        p.onCopy(w.to);
                      }}
                    >
                      <span>{w.label}</span>
                    </button>
                  </li>
                ))}
              {p.copy && (
                <li role="none">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      shut();
                      if (confirm(DISCARD)) p.onCopy("discard");
                    }}
                  >
                    <span>Discard this copy</span>
                  </button>
                </li>
              )}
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
