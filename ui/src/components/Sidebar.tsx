import { type ChatRow, groupChats, type Standing } from "../chats.ts";
import { ago } from "../shared.tsx";
import type { Chat } from "../../../src/core/wire.ts";
import Face from "./Face.tsx";

/** The tasks of the open project, under its name in the left column: the chats of every source (this page, VS Code, the
 *  chat apps, the terminal) grouped by what needs you, what is at work and the day (`groupChats`), Inbox and Routines
 *  last. A row has the face of the one whose work it is with a dot for how it stands, the chat's title, and under it what
 *  goes on. */
export default function Sidebar(p: {
  chats: Chat[];
  selected: string;
  fresh: boolean;
  standings: ReadonlyMap<string, Standing>;
  running: ReadonlySet<string>;
  onSelect: (id: string) => void;
}) {
  const { sections, pinned } = groupChats({
    chats: p.chats,
    selected: p.selected,
    fresh: p.fresh,
    standings: p.standings,
    running: p.running,
    now: Date.now() / 1000,
  });
  const row = (r: ChatRow) => (
    <li key={r.id}>
      <button
        type="button"
        className={r.waiting ? "task need" : "task"}
        aria-current={r.selected || undefined}
        title={r.name}
        onClick={() => p.onSelect(r.id)}
      >
        <Face name={r.who} size={38} state={r.waiting ? "need" : r.running ? "run" : "off"} />
        <span className="task-title">{r.name}</span>
        {r.at > 0 && <time>{ago(r.at)}</time>}
        {r.say && <small>{r.say}</small>}
      </button>
    </li>
  );
  return (
    <div className="tasks">
      {sections.map((s) => (
        <section key={s.key} aria-label={s.label}>
          <h3>{s.label}</h3>
          <ul>{s.rows.map(row)}</ul>
        </section>
      ))}
      {pinned.length > 0 && (
        <section aria-label="Feeds">
          <h3>Feeds</h3>
          <ul>{pinned.map(row)}</ul>
        </section>
      )}
    </div>
  );
}
