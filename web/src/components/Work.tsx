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
  if (f.state === "waiting_merge") {
    const wrong = [f.pr?.checks === "failed" && "checks failed", f.pr?.conflict && "conflicts"];
    const said = wrong.filter(Boolean).join(", ") || (f.pr?.checks === "passed" && "checks passed");
    return said ? `Waiting for merge: ${said}` : "Waiting for merge";
  }
  if (f.pr?.state === "merged") return "Merged";
  if (f.pr?.state === "closed") return "Closed";
  return f.state;
}

/** The Work pane: what wants the human across the project (every slip waiting, a click opens its chat and the slip), the
 *  features that halted, to retry or cancel, those at work, to put one ahead of the others, those that ship,
 *  then the open chat's progress checklist, its running jobs and its agents' table. Only what has something to show is
 *  there; "Waiting for you" always is, with `none` when nothing waits. */
export default function Work(p: {
  waiting: readonly WaitingSlip[];
  onOpen: (w: WaitingSlip) => void;
  halted: readonly FeatureSummary[];
  prs: readonly FeatureSummary[];
  onRetry: (fid: string) => void;
  onFix: (fid: string) => void;
  onCancel: (fid: string) => void;
  working: readonly FeatureSummary[];
  onUrgent: (fid: string, on: boolean) => void;
  todos: readonly Todo[] | null; // null: none to show
  rows: readonly JobRow[];
  onJump: (row: number) => void;
  onAct?: OnAct; // absent: the agents' table has no buttons (not the owner's)
}) {
  const agents = agentsOf(p.rows);
  const { prs } = p;
  const retry = (f: FeatureSummary) => (
    <>
      <button type="button" className="primary" onClick={() => p.onRetry(f.id)}>
        Retry
      </button>
      <button
        type="button"
        onClick={() =>
          confirm(`Cancel "${f.title}"? What you have not approved yet is put back.`) &&
          p.onCancel(f.id)
        }
      >
        Cancel
      </button>
    </>
  );
  return (
    <div className="work">
      <section aria-labelledby="work-waiting">
        <h2 id="work-waiting">
          Waiting for you<small>{p.waiting.length || "none"}</small>
        </h2>
        {p.waiting.length > 0 && (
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
      {p.halted.length > 0 && (
        <section aria-labelledby="work-halted">
          <h2 id="work-halted">
            Stopped<small>{p.halted.length}</small>
          </h2>
          <ul className="card-list">
            {p.halted.map((f) => (
              <li key={f.id}>
                <span>{f.title}</span>
                <small>{f.halted}</small>
                <div>{retry(f)}</div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {p.working.length > 0 && (
        <section aria-labelledby="work-features">
          <h2 id="work-features">
            Features<small>{p.working.length}</small>
          </h2>
          <ul className="card-list">
            {p.working.map((f) => (
              <li key={f.id}>
                <span>{f.title}</span>
                <small>{f.state.replaceAll("_", " ")}</small>
                <div>
                  <button
                    type="button"
                    aria-pressed={f.urgent}
                    title="An urgent feature's agents go first when there is a line for a place"
                    onClick={() => p.onUrgent(f.id, !f.urgent)}
                  >
                    {f.urgent ? "Urgent ✓" : "Make urgent"}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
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
                  {f.state === "ship_failed" && retry(f)}
                  {f.state === "waiting_merge" && (f.pr?.checks === "failed" || f.pr?.conflict) && (
                    <button type="button" className="primary" onClick={() => p.onFix(f.id)}>
                      Fix
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {p.todos && <TodoPanel todos={p.todos} startOpen />}
      <Jobs rows={p.rows} onJump={p.onJump} />
      {agents.length > 0 && (
        <section aria-labelledby="work-agents">
          <h2 id="work-agents">Agents</h2>
          <Agents rows={agents} onPick={p.onJump} onAct={p.onAct} />
        </section>
      )}
    </div>
  );
}
