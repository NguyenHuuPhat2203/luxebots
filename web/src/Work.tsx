import Agents from "./Agents";
import type { Need } from "./chats";
import type { Todo } from "./dock";
import { agentsOf, type JobRow } from "./jobrows";
import Jobs from "./Jobs";
import TodoPanel from "./TodoPanel";

/** The Work pane: what wants the human across the project (every slip waiting, a click opens its chat and the slip),
 *  then the open chat's progress checklist, its running jobs and its agents' table. A part with nothing to show is
 *  left out, except "Needs you", which says so. */
export default function Work(p: {
  needs: readonly Need[];
  onOpen: (n: Need) => void;
  todos: readonly Todo[] | null; // null: none to show
  rows: readonly JobRow[];
  onJump: (row: number) => void;
}) {
  const agents = agentsOf(p.rows);
  return (
    <div className="work">
      <section aria-labelledby="work-needs">
        <h2 id="work-needs">Needs you{p.needs.length > 0 && <small>{p.needs.length}</small>}</h2>
        {p.needs.length === 0 ? (
          <p className="work-none">Nothing is waiting for you.</p>
        ) : (
          <ul className="needs">
            {p.needs.map((n) => (
              <li key={n.id}>
                <button type="button" onClick={() => p.onOpen(n)}>
                  <i className="need-dot" aria-hidden />
                  <span>{n.head}</span>
                  {n.sub && <small>{n.sub}</small>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {p.todos && <TodoPanel todos={p.todos} startOpen />}
      <Jobs rows={p.rows} onJump={p.onJump} />
      {agents.length > 0 && (
        <section aria-labelledby="work-agents">
          <h2 id="work-agents">Agents</h2>
          <Agents rows={agents} onPick={p.onJump} />
        </section>
      )}
    </div>
  );
}
