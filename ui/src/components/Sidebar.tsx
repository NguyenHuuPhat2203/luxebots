import { useState } from "react";
import { type ChatRow, groupChats, type ChatStanding } from "../chat_list.ts";
import { timeAgo } from "../shared.tsx";
import type { Chat } from "../../../src/core/wire.ts";
import Face from "./Face.tsx";
import Icon from "./Icon.tsx";

/** The tasks of the open project, under its name in the left column: the chats of every source (this page, VS Code, the
 *  chat apps, the terminal) grouped by what needs you, what is at work and the day (`groupChats`), Inbox and Routines
 *  last. A row has the face of the one whose work it is with a dot for how it stands, the chat's title, and under it what
 *  goes on; pointed at, it has a bin (the Delete key does the same) unless an agent is at work in it. */
export default function Sidebar(p: {
  chats: Chat[];
  selected: string;
  fresh: boolean;
  standings: ReadonlyMap<string, ChatStanding>;
  running: ReadonlySet<string>;
  onSelect: (id: string) => void;
  /** answers why the task was kept, "" when it is gone */
  onDelete: (id: string) => Promise<string>;
}) {
  const [kept, setKept] = useState("");
  const { sections, pinned } = groupChats({
    chats: p.chats,
    selected: p.selected,
    fresh: p.fresh,
    standings: p.standings,
    running: p.running,
    now: Date.now() / 1000,
  });
  const remove = async (r: ChatRow) => {
    const copy = p.chats.find((c) => c.id === r.id)?.copy;
    const own = copy && !p.chats.some((c) => c.id !== r.id && c.copy?.dir === copy.dir); // no fork works in it too
    const lost = own
      ? " So is its own copy of the code, with what you did not bring into your folder or push."
      : "";
    setKept("");
    if (confirm(`Delete the task “${r.name}”? Its conversation is gone for good.${lost}`))
      setKept(await p.onDelete(r.id));
  };
  const row = (r: ChatRow, bin = true) => (
    <li key={r.id} className={bin && !r.running ? "has-do" : undefined}>
      <button
        type="button"
        className={r.waiting ? "task need" : "task"}
        aria-current={r.selected || undefined}
        title={r.name}
        aria-keyshortcuts={bin ? "Delete" : undefined}
        onClick={() => p.onSelect(r.id)}
        onKeyDown={(e) => {
          if (bin && e.key === "Delete") void remove(r);
        }}
      >
        <Face name={r.who} size={38} state={r.waiting ? "need" : r.running ? "run" : "off"} />
        <span className="task-title">{r.name}</span>
        {r.at > 0 && <time>{timeAgo(r.at)}</time>}
        {r.say && <small>{r.say}</small>}
      </button>
      {bin && !r.running && (
        <button
          type="button"
          className="row-do"
          tabIndex={-1} // the key does the same
          title="Delete this task (Del)"
          aria-label={`Delete the task ${r.name}`}
          onClick={() => void remove(r)}
        >
          <Icon name="trash-2" />
        </button>
      )}
    </li>
  );
  return (
    <div className="tasks">
      {kept && (
        <p className="tasks-kept" role="alert">
          Not deleted: {kept}.
        </p>
      )}
      {sections.map((s) => (
        <section key={s.key} aria-label={s.label}>
          <h3>{s.label}</h3>
          <ul>{s.rows.map((r) => row(r))}</ul>
        </section>
      ))}
      {pinned.length > 0 && (
        <section aria-label="Feeds">
          <h3>Feeds</h3>
          <ul>{pinned.map((r) => row(r, false))}</ul>
        </section>
      )}
    </div>
  );
}
