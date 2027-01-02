import type { ReactNode } from "react";
import type { JobView as View } from "../../../src/core/wire.ts";
import { meterCount, meterPercent } from "../blocks.ts";
import "../styles/blocks.css";

type Meter = NonNullable<View["meter"]>;
type Stat = NonNullable<View["stats"]>[number];

function MeterLine({ meter }: { meter: Meter }): ReactNode {
  const percent = meterPercent(meter.done, meter.total);
  return (
    <div className="job-line">
      <span className="job-label">{meter.label}</span>{" "}
      {percent !== null && (
        <>
          <span className="job-bar" role="img" aria-label={`${meter.label} ${meterCount(meter)}`}>
            <span style={{ width: `${percent}%` }} />
          </span>{" "}
        </>
      )}
      <span>{meterCount(meter)}</span>
    </div>
  );
}

export default function JobView({ view }: { view: View }): ReactNode {
  const { meter, stats, stage } = view;
  return (
    <div className="job">
      {meter && <MeterLine meter={meter} />}
      {!!stats?.length && (
        <div className="job-line">
          {stats.map(
            (stat: Stat, index: number): ReactNode => (
              <span key={stat.label}>
                {index > 0 && " - "}
                <span className="job-label">{stat.label}</span> {stat.value}
              </span>
            ),
          )}
        </div>
      )}
      {stage && <div className="job-line job-stage">{stage}</div>}
    </div>
  );
}
