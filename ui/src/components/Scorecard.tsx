import type { ReactNode } from "react";
import type { CacheNumbers, ScorecardBody } from "../../../src/core/wire.ts";
import { money } from "../format.ts";
import { TabStatus, useLock, useResource, useRun } from "../shared.tsx";

type Stats = NonNullable<ScorecardBody["stats"]>;
type StatsProps = { stats: Stats };

const SECONDS_PER_HOUR: number = 3600;
const CACHE_LABELS: Record<keyof CacheNumbers, string> = {
  runs: "Agent runs",
  input: "Uncached input tokens",
  cacheRead: "Read from cache",
  cacheWrite: "Written to cache",
  cacheWrite1h: "Written to the hour cache",
  resumed: "Resumed sessions",
  expired: "Cache expired",
  rewritten: "Rewritten tokens",
  changed: "Changed model or tools",
  hourNet: "Hour cache would save (token equivalents)",
};

function signedShare(signed: number, asked: number): string {
  return asked ? `${Math.round((signed / asked) * 100)}% (${signed} of ${asked})` : "none asked";
}

function dollars(amount: number): string {
  return money(amount, 2);
}

function isCacheKey(key: string): key is keyof CacheNumbers {
  return key in CACHE_LABELS;
}

type FactProps = { label: string; value: ReactNode };

function Fact({ label, value }: FactProps): ReactNode {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}

function FeatureCard({ stats }: StatsProps): ReactNode {
  const deployed = stats.deployedMeans;
  return (
    <section className="card">
      <h3>Features</h3>
      <dl className="facts">
        <Fact label="Total" value={stats.features} />
        <Fact label="Deployed" value={stats.deployed} />
        <Fact label="Halted" value={stats.halted} />
        <Fact label="Declined" value={stats.declined} />
        <Fact label="Open" value={stats.open} />
        <Fact label="Cost" value={dollars(stats.costUsd)} />
        {stats.costPerChange !== null && (
          <>
            <dt>Per approved change</dt>
            <dd>
              {dollars(stats.costPerChange)}, {stats.changesApproved} approved,{" "}
              {stats.changesSentBack} sent back
            </dd>
          </>
        )}
        {deployed && (
          <>
            <dt>A deployed one</dt>
            <dd>
              {dollars(deployed.costUsd)}, {deployed.fixRounds.toFixed(1)} fix rounds,{" "}
              {(deployed.medianS / SECONDS_PER_HOUR).toFixed(1)} h to deploy (median)
            </dd>
          </>
        )}
      </dl>
    </section>
  );
}

function FeatureWeeksCard({ stats }: StatsProps): ReactNode {
  return (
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
          {stats.weeks.map(
            (week): ReactNode => (
              <tr key={week.week}>
                <td>{week.week}</td>
                <td>{week.started}</td>
                <td>{week.deployed}</td>
                <td>
                  {week.signedFirstPct !== null ? `${Math.round(week.signedFirstPct)}%` : "none"}
                </td>
                <td>{dollars(week.avgCostUsd)}</td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </section>
  );
}

function GateCards({ stats }: StatsProps): ReactNode {
  return (
    <>
      {stats.firstAnswers.length > 0 && (
        <section className="card">
          <h3>Signed the first time a human was asked</h3>
          <dl className="facts">
            {stats.firstAnswers.map(
              (answer): ReactNode => (
                <Fact
                  key={`${answer.gate}-${answer.who}`}
                  label={answer.who ? `${answer.gate}, ${answer.who}` : answer.gate}
                  value={signedShare(answer.signed, answer.asked)}
                />
              ),
            )}
          </dl>
        </section>
      )}
      {stats.withoutHuman.length > 0 && (
        <section className="card">
          <h3>Gates that passed without a human</h3>
          <dl className="facts">
            {stats.withoutHuman.map(
              (passed): ReactNode => (
                <Fact key={passed.by} label={passed.by} value={passed.count} />
              ),
            )}
          </dl>
        </section>
      )}
      {stats.failedChecks.length > 0 && (
        <section className="card">
          <h3>Checks that failed on a coder's change</h3>
          <dl className="facts">
            {stats.failedChecks.map(
              (check): ReactNode => (
                <Fact key={check.name} label={check.name} value={`${check.count} times`} />
              ),
            )}
          </dl>
        </section>
      )}
    </>
  );
}

type ChangesProps = { changes: NonNullable<Stats["changes"]> };

function ChangesCard({ changes }: ChangesProps): ReactNode {
  return (
    <section className="card">
      <h3>Changes</h3>
      <dl className="facts">
        <Fact label="Made" value={changes.total} />
        <Fact label="Approved by the checks" value={changes.byChecks} />
        <Fact label="Approved by a human" value={changes.byHuman} />
        <Fact label="Sent back" value={changes.sentBack} />
        <Fact label="Open" value={changes.open} />
        <Fact label="Cost" value={dollars(changes.costUsd)} />
        {changes.costPerApproved !== null && (
          <Fact label="Per approved change" value={dollars(changes.costPerApproved)} />
        )}
        {changes.failedChecks.map(
          (failed): ReactNode => (
            <Fact
              key={failed.name}
              label={`Check ${failed.name} failed`}
              value={`${failed.count} times`}
            />
          ),
        )}
      </dl>
      {changes.weeks.length > 0 && <ChangeWeeks changes={changes} />}
    </section>
  );
}

function ChangeWeeks({ changes }: ChangesProps): ReactNode {
  return (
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
        {changes.weeks.map(
          (week): ReactNode => (
            <tr key={week.week}>
              <td>{week.week}</td>
              <td>{week.changes}</td>
              <td>{week.approved}</td>
              <td>{week.sentBack}</td>
              <td>{week.costPerApproved !== null ? dollars(week.costPerApproved) : "none"}</td>
            </tr>
          ),
        )}
      </tbody>
    </table>
  );
}

function CacheCard({ cache }: { cache: CacheNumbers }): ReactNode {
  return (
    <section className="card">
      <h3>Prompt cache</h3>
      <dl className="facts">
        {Object.keys(CACHE_LABELS)
          .filter(isCacheKey)
          .map((key): ReactNode => {
            const value = cache[key];
            return value === undefined ? null : (
              <Fact key={key} label={CACHE_LABELS[key]} value={value.toLocaleString()} />
            );
          })}
      </dl>
    </section>
  );
}

function StatsCards({ stats }: StatsProps): ReactNode {
  return (
    <>
      {stats.features > 0 && <FeatureCard stats={stats} />}
      {stats.weeks.length > 0 && <FeatureWeeksCard stats={stats} />}
      <GateCards stats={stats} />
      {stats.changes !== null && <ChangesCard changes={stats.changes} />}
      {stats.cache !== null && <CacheCard cache={stats.cache} />}
    </>
  );
}

type RetroCardProps = {
  proposals: ScorecardBody["retro"];
  isLocked: boolean;
  isBusy: boolean;
  refreshText: string;
  onApply: (proposal: number) => void;
  onRefresh: () => void;
};

function RetroCard({
  proposals,
  isLocked,
  isBusy,
  refreshText,
  onApply,
  onRefresh,
}: RetroCardProps): ReactNode {
  return (
    <section className="card">
      <h3>What keeps going wrong</h3>
      <p className="note">
        The last report's proposals. Refresh asks the model again, which costs a little.
      </p>
      {proposals.length === 0 && <p className="note">No proposals yet.</p>}
      <ul className="card-list">
        {proposals.map(
          (proposal): ReactNode => (
            <li key={proposal.number}>
              <span>
                {proposal.number}. {proposal.kind}: {proposal.problem}
              </span>
              <small>
                seen {proposal.seen} {proposal.seen === 1 ? "time" : "times"}
              </small>
              <small>{proposal.proposal}</small>
              <div>
                <button
                  type="button"
                  disabled={isLocked}
                  onClick={(): void => onApply(proposal.number)}
                >
                  Apply {proposal.number}
                </button>
              </div>
            </li>
          ),
        )}
      </ul>
      <button type="button" disabled={isBusy} onClick={onRefresh}>
        {refreshText}
      </button>
    </section>
  );
}

type ScorecardProps = { onApply: (proposal: number) => void };

export default function Scorecard({ onApply }: ScorecardProps): ReactNode {
  const { data, error, loading, load } = useResource<ScorecardBody>("/api/scorecard");
  const { busy, reply, run, label } = useRun("/api/scorecard", load);
  const [isLocked, lock] = useLock();
  const apply = (proposal: number): void => {
    lock();
    onApply(proposal);
  };
  return (
    <div className="tab">
      {data &&
        (data.stats ? <StatsCards stats={data.stats} /> : <p className="note">Nothing yet.</p>)}
      {data && (
        <RetroCard
          proposals={data.retro}
          isLocked={isLocked}
          isBusy={!!busy}
          refreshText={label("retro", "Refresh")}
          onApply={apply}
          onRefresh={(): void => void run("/retro", "retro")}
        />
      )}
      <TabStatus error={error} loading={loading} reply={reply} />
    </div>
  );
}
