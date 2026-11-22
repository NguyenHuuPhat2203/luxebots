import { memo, useEffect, useState } from "react";
import { fmtSecs, type Run, resultInput } from "./feed";
import Icon from "./Icon";
import Transcript from "./Transcript";

/** One agent run on a feature channel: compact header, live preview while running, steps on expand.
 *  `slips` = gate slip texts: a result equal to one is shown by the gate card, not repeated here. */
function FeatureRun({ run, slips }: { run: Run; slips: Set<string> }) {
  const [open, setOpen] = useState(false);
  const [t0] = useState(Date.now());
  const [now, setNow] = useState(t0);
  const result = run.rows.findLast((m) => m.kind === "result");
  useEffect(() => {
    if (result) return;
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, [result]);
  const info = resultInput(result);
  const failed = !!info.is_error;
  const tools = run.rows.filter((m) => m.kind === "tool_use").length;
  const live = run.rows.findLast((m) => m.kind === "tool_use");
  const lines = run.rows.filter((m) => !(m.kind === "result" && slips.has(m.text)));
  return (
    <div className={`agent ${result ? (failed ? "failed" : "done") : "running"}`}>
      <button
        type="button"
        className="agent-head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className={`avatar r-${run.role}`}>{run.role.slice(0, 2)}</span>
        <b className={`r-${run.role}`}>{run.role}</b>
        <span className="agent-desc">· {run.fid}</span>
        <span className="agent-status">
          {result ? (
            <>
              <Icon name={failed ? "x" : "check"} />
              &nbsp;{tools} tools
              {info.cost_usd != null && ` · $${info.cost_usd.toFixed(2)}`}
              {info.duration_ms != null && ` · ${fmtSecs(info.duration_ms)}`}
            </>
          ) : (
            <>
              <span className="dot" />
              {tools} tools · {fmtSecs(now - t0)}
            </>
          )}
        </span>
      </button>
      {!result && live && (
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
