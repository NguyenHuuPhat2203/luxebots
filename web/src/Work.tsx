import Agents from "./Agents";
import type { Need } from "./chats";
import type { Todo } from "./dock";
import { agentsOf, type JobRow } from "./jobrows";
import Jobs from "./Jobs";
import TodoPanel from "./TodoPanel";

/** A part of the pane with nothing in it yet: its heading and one quiet line that says what shows there. */
function Quiet(p: { id: string; title: string; text: string }) {
  return (
    <section aria-labelledby={p.id}>
      <h2 id={p.id}>{p.title}</h2>
      <p className="work-none">{p.text}</p>
    </section>
  );
}

/** The Work pane: what wants the human across the project (every slip waiting, a click opens its chat and the slip),
 *  then the open chat's progress checklist, its running jobs and its agents' table. A part with nothing to show has
 *  its heading and one line that says what will show there, so the rail reads as a place, not a gap. */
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
      {p.todos ? (
        <TodoPanel todos={p.todos} startOpen />
      ) : (
        <Quiet id="work-progress" title="Progress" text="The agent's checklist shows here." />
      )}
      <Jobs
        rows={p.rows}
        onJump={p.onJump}
        empty={<Quiet id="work-jobs" title="Jobs" text="Checks and agents that run show here." />}
      />
      {agents.length > 0 ? (
        <section aria-labelledby="work-agents">
          <h2 id="work-agents">Agents</h2>
          <Agents rows={agents} onPick={p.onJump} />
        </section>
      ) : (
        <Quiet id="work-agents" title="Agents" text="The agents of this chat show here." />
      )}
    </div>
  );
}
