import { type ChatRow, groupChats, waitingChats } from "../chats.ts";
import Icon from "./Icon.tsx";
import { ago } from "../shared.tsx";
import type { Chat, FeatureSummary, SlipMsg } from "../../../src/core/wire.ts";

/** The Chats pane: New chat, then the chats of every source (web, VS Code, the chat apps, the terminal) grouped by what
 *  needs you, what runs and the day (`groupChats`), Inbox and Routines last. A row has its mark on the left (a gold dot
 *  while a slip waits in it, a pulse while it runs), says where the chat lives when that is not the web, and the time of
 *  its last line. */
export default function ChatsPane(p: {
  chats: Chat[];
  selected: string;
  slips: readonly SlipMsg[];
  features: readonly FeatureSummary[];
  running: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onNew: () => void;
}) {
  const { sections, pinned } = groupChats({
    chats: p.chats,
    selected: p.selected,
    waiting: waitingChats(p.slips, p.features),
    running: p.running,
    now: Date.now() / 1000,
  });
  const row = (r: ChatRow) => (
    <li key={r.id}>
      <button
        type="button"
        className="chat-row"
        aria-current={r.selected || undefined}
        onClick={() => p.onSelect(r.id)}
      >
        <span className="cr-mark">
          {r.waiting ? (
            <i className="need-dot" role="img" aria-label="Waiting for you" />
          ) : (
            r.running && <i className="dot" role="img" aria-label="Running" />
          )}
        </span>
        <span className="cr-title">{r.name}</span>
        {r.at > 0 && <time className="cr-side">{ago(r.at)}</time>}
        {r.source && <small className="cr-source">{r.source}</small>}
      </button>
    </li>
  );
  return (
    <nav className="chats-pane" aria-label="Chats">
      <button type="button" className="new-chat" onClick={p.onNew}>
        <Icon name="plus" />
        New chat
      </button>
      <div className="chats-scroll">
        {sections.map((s) => (
          <section key={s.key} aria-label={s.label}>
            <h2>{s.label}</h2>
            <ul>{s.rows.map(row)}</ul>
          </section>
        ))}
      </div>
      {pinned.length > 0 && <ul className="chats-pinned">{pinned.map(row)}</ul>}
    </nav>
  );
}
