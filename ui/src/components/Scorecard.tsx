import type { ReactNode } from "react";
import { TabStatus, useLock, useResource, useRun } from "../shared.tsx";
import type { CacheNumbers, ScorecardBody } from "../../../src/core/wire.ts";
import { money } from "../format.ts";

const pct = (signed: number, asked: number) =>
  asked ? `${Math.round((signed / asked) * 100)}% (${signed} of ${asked})` : "none asked";
const usd = (n: number) => money(n, 2);
const KEYS: Record<keyof CacheNumbers, string> = {
  runs: "Agent runs",
  input: "Uncached input tokens",
  cache_read: "Read from cache",
  cache_write: "Written to cache",
  cache_write_1h: "Written to the hour cache",
  resumed: "Resumed sessions",
  expired: "Cache expired",
  rewritten: "Rewritten tokens",
  changed: "Changed model or tools",
  hour_net: "Hour cache would save (token equivalents)",
};

const Row = ({ k, v }: { k: string; v: ReactNode }) => (
  <>
    <dt>{k}</dt>
    <dd>{v}</dd>
  </>
);

function Numbers({ s }: { s: NonNullable<ScorecardBody["stats"]> }) {
  const d = s.deployed_means;
  const c = s.cache;
  return (
    <>
      {s.features > 0 && (
        <section className="card">
          <h3>Features</h3>
          <dl className="facts">
            <dt>Total</dt>
            <dd>{s.features}</dd>
            <dt>Deployed</dt>
            <dd>{s.deployed}</dd>
            <dt>Halted</dt>
            <dd>{s.halted}</dd>
            <dt>Declined</dt>
            <dd>{s.declined}</dd>
            <dt>Open</dt>
            <dd>{s.open}</dd>
            <dt>Cost</dt>
            <dd>{usd(s.cost_usd)}</dd>
            {s.cost_per_change !== null && (
              <>
                <dt>Per approved change</dt>
                <dd>
                  {usd(s.cost_per_change)}, {s.changes_approved} approved, {s.changes_sent_back}{" "}
                  sent back
                </dd>
              </>
            )}
            {d && (
              <>
                <dt>A deployed one</dt>
                <dd>
                  {usd(d.cost_usd)}, {d.fix_rounds.toFixed(1)} fix rounds,{" "}
                  {(d.median_s / 3600).toFixed(1)} h to deploy (median)
                </dd>
              </>
            )}
          </dl>
        </section>
      )}
      {s.weeks.length > 0 && (
        <section className="card">
          <h3>By the week a feature started</h3>
          <table className="grid">
            <thead>
              <tr>
                <th>Week</th>
                <th>Started</th>
                <th>Deployed</th>
                <th>Signed first time</th>
                <th>Average cost</th>
              </tr>
            </thead>
            <tbody>
              {s.weeks.map((w) => (
                <tr key={w.week}>
                  <td>{w.week}</td>
                  <td>{w.started}</td>
                  <td>{w.deployed}</td>
                  <td>
                    {w.signed_first_pct !== null ? `${Math.round(w.signed_first_pct)}%` : "none"}
                  </td>
                  <td>{usd(w.avg_cost_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {s.first_answers.length > 0 && (
        <section className="card">
          <h3>Signed the first time a human was asked</h3>
          <dl className="facts">
            {s.first_answers.map((a) => (
              <Row
                key={`${a.gate}-${a.who}`}
                k={a.who ? `${a.gate}, ${a.who}` : a.gate}
                v={pct(a.signed, a.asked)}
              />
            ))}
          </dl>
        </section>
      )}
      {s.without_human.length > 0 && (
        <section className="card">
          <h3>Gates that passed without a human</h3>
          <dl className="facts">
            {s.without_human.map((w) => (
              <Row key={w.by} k={w.by} v={w.count} />
            ))}
          </dl>
        </section>
      )}
      {s.failed_checks.length > 0 && (
        <section className="card">
          <h3>Checks that failed on a coder's change</h3>
          <dl className="facts">
            {s.failed_checks.map((c) => (
              <Row key={c.name} k={c.name} v={`${c.count} times`} />
            ))}
          </dl>
        </section>
      )}
      {s.changes !== null && (
        <section className="card">
          <h3>Changes</h3>
          <dl className="facts">
            <Row k="Made" v={s.changes.total} />
            <Row k="Approved by the checks" v={s.changes.by_checks} />
            <Row k="Approved by a human" v={s.changes.by_human} />
            <Row k="Sent back" v={s.changes.sent_back} />
            <Row k="Open" v={s.changes.open} />
            <Row k="Cost" v={usd(s.changes.cost_usd)} />
            {s.changes.cost_per_approved !== null && (
              <Row k="Per approved change" v={usd(s.changes.cost_per_approved)} />
            )}
            {s.changes.failed_checks.map((f) => (
              <Row key={f.name} k={`Check ${f.name} failed`} v={`${f.count} times`} />
            ))}
          </dl>
          {s.changes.weeks.length > 0 && (
            <table className="grid">
              <thead>
                <tr>
                  <th>Week</th>
                  <th>Made</th>
                  <th>Approved</th>
                  <th>Sent back</th>
                  <th>Per approved</th>
                </tr>
              </thead>
              <tbody>
                {s.changes.weeks.map((w) => (
                  <tr key={w.week}>
                    <td>{w.week}</td>
                    <td>{w.changes}</td>
                    <td>{w.approved}</td>
                    <td>{w.sent_back}</td>
                    <td>{w.cost_per_approved !== null ? usd(w.cost_per_approved) : "none"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
      {c !== null && (
        <section className="card">
          <h3>Prompt cache</h3>
          <dl className="facts">
            {(Object.keys(KEYS) as (keyof CacheNumbers)[]).map((k) => {
              const v = c[k];
              return v === undefined ? null : <Row key={k} k={KEYS[k]} v={v.toLocaleString()} />;
            })}
          </dl>
        </section>
      )}
    </>
  );
}

/** How the changes and features went in numbers (/stats), and what /retro proposes. Refresh sends `/retro` through this
 *  tab's route (one small model call, it costs); Apply n goes to the open chat like typed text, so the
 *  chat's developer does it (`apply`). */
export default function Scorecard(p: { apply: (n: number) => void }) {
  const { data, error, loading, load } = useResource<ScorecardBody>("/api/scorecard");
  const { busy, reply, run, label } = useRun("/api/scorecard", load);
  const [locked, lock] = useLock();
  return (
    <div className="tab">
      {data && (data.stats ? <Numbers s={data.stats} /> : <p className="note">Nothing yet.</p>)}
      {data && (
        <section className="card">
          <h3>What keeps going wrong</h3>
          <p className="note">
            The last report's proposals. Refresh asks the model again, which costs a little.
          </p>
          {data.retro.length === 0 && <p className="note">No proposals yet.</p>}
          <ul className="card-list">
            {data.retro.map((x) => (
              <li key={x.n}>
                <span>
                  {x.n}. {x.kind}: {x.problem}
                </span>
                <small>
                  seen {x.seen} {x.seen === 1 ? "time" : "times"}
                </small>
                <small>{x.proposal}</small>
                <div>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => {
                      lock();
                      p.apply(x.n);
                    }}
                  >
                    Apply {x.n}
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <button type="button" disabled={!!busy} onClick={() => run("/retro", "retro")}>
            {label("retro", "Refresh")}
          </button>
        </section>
      )}
      <TabStatus error={error} loading={loading} reply={reply} />
    </div>
  );
}
