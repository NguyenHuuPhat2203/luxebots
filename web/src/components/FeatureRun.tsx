import { memo, useState } from "react";
import { fmtDur, target } from "../blocks.ts";
import { Bar, Body, dash, useClock, useRel } from "../blocks/Frame.tsx";
import { AgentName, Nested, RunMark } from "../blocks/task.tsx";
import { latestTool, type Run, resultInput } from "../feed.ts";

/** One agent run on a feature channel, drawn as one subagent row in a frame: `>>> role fid` while it runs (`[+]` or `[-]`
 *  once it is done), the tool it is at, and in the foot `N tools - $0.12 - 1m04s`. A click on the name opens the run's own
 *  blocks. `gateTexts` = gate slip texts: a result equal to one is shown by the gate card, not repeated here. */
function FeatureRun({ run, gateTexts }: { run: Run; gateTexts: Set<string> }) {
  const [open, setOpen] = useState(false);
  const rel = useRel();
  const own = run.rows.filter((m) => !m.parent); // a subagent's steps are in the Task block, not here
  const result = own.findLast((m) => m.kind === "result");
  const info = resultInput(result);
  const state = result
    ? info.is_error
      ? "failed"
      : "done"
    : run.live
      ? "running"
      : run.done
        ? "done"
        : "stopped";
  useClock(state === "running");
  const from = own[0]?.at ? own[0].at * 1000 : undefined;
  const ms = info.duration_ms ?? (state === "running" && from ? Date.now() - from : undefined);
  const tools = own.filter((m) => m.kind === "tool_use").length;
  const at = state === "running" ? latestTool(own) : undefined;
  const what =
    at &&
    (target(at.tool ?? "", (at.input ?? {}) as Record<string, unknown>) || at.text.split("\n")[0]);
  const meta = [`${tools} ${tools === 1 ? "tool" : "tools"}`];
  if (info.cost_usd != null) meta.push(`$${info.cost_usd.toFixed(2)}`);
  if (ms !== undefined) meta.push(fmtDur(ms));
  return (
    <div className="blk-wrap" data-row={run.at}>
      <div className={`blk st-${state}`}>
        <Bar>
          <RunMark state={state} />{" "}
          <button
            type="button"
            className="row-toggle fg"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <AgentName name={run.role} /> {run.fid}
          </button>
        </Bar>
        {at && (
          <Body>
            <div className="ln blk-dim">
              {"'- "}
              {at.tool}
              {what && `: ${rel(what)}`}
            </div>
          </Body>
        )}
        {open && (
          <Body>
            <Nested
              rows={own.filter((m) => !(m.kind === "result" && gateTexts.has(m.text)))}
              live={run.live}
            />
          </Body>
        )}
        <Bar dim>{dash(meta)}</Bar>
      </div>
    </div>
  );
}
export default memo(FeatureRun);
