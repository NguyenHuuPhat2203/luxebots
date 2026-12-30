import Agents, { type OnAct, Person } from "./Agents";
import type { FeatureSummary } from "../../../src/core/wire.ts";
import type { WaitingSlip } from "../chat_list";
import type { Todo } from "../blocks";
import { agentsOf, type JobRow } from "../job_rows";
import { stageOf } from "../feature_stage";
import { TEAM } from "../types";
import Icon from "./Icon";
import Jobs from "./Jobs";
import TodoPanel from "./TodoPanel";

/** What stands at the host's side of a feature that ships: its request, and what is wrong with it. */
function shipSays(f: FeatureSummary): string {
  if (f.state !== "waiting_merge") return f.pr?.state === "closed" ? "Closed" : stageOf(f).say;
  const wrong = [f.pr?.checks === "failed" && "checks failed", f.pr?.conflict && "conflicts"];
  const said = wrong.filter(Boolean).join(", ") || (f.pr?.checks === "passed" && "checks passed");
  return said ? `Waiting for the merge: ${said}` : "Waiting for the merge";
}

/** The Team pane: what wants the human across the project (every slip waiting, a click opens its chat and the slip), then
 *  the open chat's agents at work, its checklist and jobs, those over and those at rest; and the project's features: the
 *  ones that halted, to retry or cancel, those on their way, to put one ahead of the others, those that ship. Only what has
 *  something to show is there. */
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
  const at = agents.filter((r) => r.status === "running");
  const over = agents.filter((r) => r.status !== "running");
  const rest = TEAM.filter(
    (r) => !agents.some((a) => a.name === r) && !p.waiting.some((w) => w.who === r),
  );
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
      {p.waiting.length > 0 && (
        <section aria-labelledby="work-waiting">
          <h2 id="work-waiting">Waiting for you</h2>
          <ul className="crew">
            {p.waiting.map((w) => (
              <li key={w.id}>
                <Person
                  name={w.who}
                  state="need"
                  head={w.head}
                  says={w.sub}
                  onPick={() => p.onOpen(w)}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      {at.length > 0 && (
        <section aria-labelledby="work-at">
          <h2 id="work-at">Working</h2>
          <Agents rows={at} onPick={p.onJump} onAct={p.onAct} />
        </section>
      )}
      {p.todos && <TodoPanel todos={p.todos} startOpen />}
      <Jobs
        rows={p.rows.filter((r) => r.kind === "bash" || r.kind === "check")}
        onJump={p.onJump}
      />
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
                <small>{stageOf(f).say}</small>
                <div>
                  <button
                    type="button"
                    aria-pressed={f.urgent}
                    title="An urgent feature's agents go first when there is a line for a place"
                    onClick={() => p.onUrgent(f.id, !f.urgent)}
                  >
                    {f.urgent ? "Urgent" : "Make urgent"} {f.urgent && <Icon name="check" />}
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
                <small>{shipSays(f)}</small>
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
      {over.length > 0 && (
        <section aria-labelledby="work-over">
          <h2 id="work-over">Worked here</h2>
          <Agents rows={over} onPick={p.onJump} onAct={p.onAct} />
        </section>
      )}
      <section aria-labelledby="work-rest">
        <h2 id="work-rest">Resting</h2>
        <ul className="crew rest">
          {rest.map((r) => (
            <li key={r}>
              <Person name={r} state="off" says="Ready" />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
