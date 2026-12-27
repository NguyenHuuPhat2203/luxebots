import { type ChatRow, groupChats, type Standing } from "../chats.ts";
import { desktop } from "../desktop.ts";
import { repoName } from "../dock.ts";
import { ago } from "../shared.tsx";
import type { Chat } from "../../../src/core/wire.ts";
import Face from "./Face.tsx";
import Icon from "./Icon.tsx";

/** The task list of the open project: New task, then the chats of every source (this page, VS Code, the chat apps, the
 *  terminal) grouped by what needs you, what is at work and the day (`groupChats`), Inbox and Routines last. A row has the
 *  face of the one whose work it is with a dot for how it stands, the chat's title, and under it what goes on. */
export default function Sidebar(p: {
  repo: string;
  chats: Chat[];
  selected: string;
  fresh: boolean;
  standings: ReadonlyMap<string, Standing>;
  running: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onNew: () => void;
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
        <Face name={r.who} state={r.waiting ? "need" : r.running ? "run" : "off"} />
        <span className="task-title">{r.name}</span>
        {r.at > 0 && <time>{ago(r.at)}</time>}
        {r.say && <small>{r.say}</small>}
      </button>
    </li>
  );
  return (
    <nav className="sidebar" aria-label="Tasks">
      <h2>{repoName(p.repo) || "No project"}</h2>
      <p className="where" title={p.repo}>
        {p.repo}
      </p>
      <button type="button" className="new-task" onClick={p.onNew}>
        <Icon name="plus" />
        <span>New task</span>
        {desktop && <kbd>Ctrl N</kbd>}
      </button>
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
    </nav>
  );
}
