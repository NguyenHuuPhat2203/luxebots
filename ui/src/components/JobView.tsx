import type { JobView as View } from "../../../src/core/wire.ts";
import { meterBar, meterCount } from "../blocks.ts";
import "../styles/blocks.css";

/** What a known CLI's output says, as the lines of a block: a meter (`label ████░░░░░░░░ 3/10`; with no total yet, no bar,
 *  just `label 3`), the stats (`label value - label value`) and the latest stage, cut to one line. Bash blocks and the
 *  jobs panel draw it alike. */
export default function JobView({ view }: { view: View }) {
  const { meter, stats, stage } = view;
  const bar = meter && meterBar(meter.done, meter.total);
  return (
    <div className="job">
      {meter && (
        <div className="job-line">
          <span className="job-label">{meter.label}</span>{" "}
          {bar && (
            <>
              <span
                className="job-bar"
                role="img"
                aria-label={`${meter.label} ${meterCount(meter)}`}
              >
                <span className="on">{bar.on}</span>
                <span className="off">{bar.off}</span>
              </span>{" "}
            </>
          )}
          <span>{meterCount(meter)}</span>
        </div>
      )}
      {!!stats?.length && (
        <div className="job-line">
          {stats.map((s, i) => (
            <span key={s.label}>
              {i > 0 && " - "}
              <span className="job-label">{s.label}</span> {s.value}
            </span>
          ))}
        </div>
      )}
      {stage && <div className="job-line job-stage">{stage}</div>}
    </div>
  );
}
