import Agents, { type OnAct } from "./Agents";
import type { FeatureSummary } from "../../../src/core/wire.ts";
import type { WaitingSlip } from "../chats";
import type { Todo } from "../blocks";
import { agentsOf, type JobRow } from "../jobrows";
import Jobs from "./Jobs";
import TodoPanel from "./TodoPanel";

function prStateLabel(f: FeatureSummary): string {
  if (f.state === "shipping") return "Shipping";
  if (f.state === "ship_failed") return "Ship failed";
  if (f.state === "waiting_merge") return "Waiting for merge";
  if (f.pr?.state === "merged") return "Merged";
  if (f.pr?.state === "closed") return "Closed";
  return f.state;
}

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
  waiting: readonly WaitingSlip[];
  onOpen: (w: WaitingSlip) => void;
  prs: readonly FeatureSummary[];
  onRetryPR: (fid: string) => void;
  todos: readonly Todo[] | null; // null: none to show
  rows: readonly JobRow[];
  onJump: (row: number) => void;
  onAct?: OnAct; // absent: the agents' table has no buttons (not the owner's)
}) {
  const agents = agentsOf(p.rows);
  const { prs } = p;
  return (
    <div className="work">
      <section aria-labelledby="work-waiting">
        <h2 id="work-waiting">
          Waiting for you{p.waiting.length > 0 && <small>{p.waiting.length}</small>}
        </h2>
        {p.waiting.length === 0 ? (
          <p className="work-none">Nothing is waiting for you.</p>
        ) : (
          <ul className="needs">
            {p.waiting.map((w) => (
              <li key={w.id}>
                <button type="button" onClick={() => p.onOpen(w)}>
                  <i className="need-dot" aria-hidden />
                  <span>{w.head}</span>
                  {w.sub && <small>{w.sub}</small>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {prs.length > 0 && (
        <section aria-labelledby="work-prs">
          <h2 id="work-prs">
            Merge / Pull Requests<small>{prs.length}</small>
          </h2>
          <ul className="card-list">
            {prs.map((f) => (
              <li key={f.id}>
                <span>{f.title}</span>
                <small>{prStateLabel(f)}</small>
                {f.state === "ship_failed" && f.halted && <small>{f.halted}</small>}
                <div>
                  {f.pr && /^https?:\/\//i.test(f.pr.url) && (
                    <a href={f.pr.url} target="_blank" rel="noreferrer">
                      {f.pr.ref}
                    </a>
                  )}
                  {f.state === "ship_failed" && (
                    <button type="button" className="primary" onClick={() => p.onRetryPR(f.id)}>
                      Retry PR
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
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
          <Agents rows={agents} onPick={p.onJump} onAct={p.onAct} />
        </section>
      ) : (
        <Quiet id="work-agents" title="Agents" text="The agents of this chat show here." />
      )}
    </div>
  );
}
