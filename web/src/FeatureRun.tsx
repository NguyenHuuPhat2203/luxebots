import { memo, useState } from "react";
import Avatar from "./Avatar";
import { fmtSecs, type Run, resultInput } from "./feed";
import Icon from "./Icon";
import Transcript from "./Transcript";
import { useNow } from "./useNow";

/** One agent run on a feature channel: compact header, live preview while running, steps on expand.
 *  `slips` = gate slip texts: a result equal to one is shown by the gate card, not repeated here. */
function FeatureRun({ run, slips }: { run: Run; slips: Set<string> }) {
  const [open, setOpen] = useState(false);
  const [t0] = useState(Date.now);
  const result = run.rows.findLast((m) => m.kind === "result");
  const now = useNow(run.live);
  const from = run.rows[0]?.at ? run.rows[0].at * 1000 : t0;
  const info = resultInput(result);
  const failed = !!info.is_error;
  const tools = run.rows.filter((m) => m.kind === "tool_use").length;
  const live = run.rows.findLast((m) => m.kind === "tool_use");
  const lines = run.rows.filter((m) => !(m.kind === "result" && slips.has(m.text)));
  return (
    <div
      className={`agent ${result ? (failed ? "failed" : "done") : run.live ? "running" : "ended"}`}
      data-row={run.at}
    >
      <button
        type="button"
        className="agent-head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Avatar name={run.role} />
        <b className={`r-${run.role}`}>{run.role}</b>
        <span className="agent-desc">{run.fid}</span>
        <span className="agent-status">
          {result ? (
            <>
              <span className={failed ? "mark failed" : "mark done"}>
                <Icon name={failed ? "circle-x" : "circle-check"} />
              </span>
              <span>{tools} tools</span>
              {info.cost_usd != null && <span>${info.cost_usd.toFixed(2)}</span>}
              {info.duration_ms != null && <span>{fmtSecs(info.duration_ms)}</span>}
            </>
          ) : (
            <>
              <span className={run.live ? "spin" : "mark"}>
                <Icon name={run.live ? "loader-circle" : "circle"} />
              </span>
              <span>{tools} tools</span>
              {run.live && <span>{fmtSecs(now - from)}</span>}
            </>
          )}
        </span>
      </button>
      {run.live && live && (
        <div className="agent-steps live-line">
          <b>{live.tool}</b> <span className="dim">{live.text}</span>
        </div>
      )}
      {open && (
        <div className="agent-steps">
          {lines.map((m, i) => (
            <Transcript key={m.id ?? `r${i}`} m={m} />
          ))}
        </div>
      )}
    </div>
  );
}
export default memo(FeatureRun);
