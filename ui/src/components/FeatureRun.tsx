import { memo, useState } from "react";
import { formatDuration, target } from "../blocks.ts";
import { Glyph, useClock, useRel } from "../blocks/Frame.tsx";
import { Nested } from "../blocks/TaskBlock.tsx";
import { count, money } from "../format.ts";
import { latestTool, type RunGroup, resultInput } from "../feed.ts";
import type { RunState } from "../types.ts";
import Icon from "./Icon.tsx";
import Markdown from "./Markdown.tsx";

const LABEL: Record<RunState, string> = {
  running: "Working",
  done: "Finished",
  failed: "Failed",
  stopped: "Stopped",
};

/** One agent's run on a feature, under its face: one line with the state's dot, what it is at while it works, else how much
 *  it took (`14 tools, $0.12, 1m04s`), and under it the last thing it said. A click opens the run's own blocks. `gateTexts` = gate slip texts: a result equal to
 *  one is shown by the gate card, not repeated here. */
function FeatureRun({ run, gateTexts }: { run: RunGroup; gateTexts: Set<string> }) {
  const [open, setOpen] = useState(false);
  const rel = useRel();
  const own = run.rows.filter((m) => !m.parent); // a subagent's steps are in the Task block, not here
  const result = own.findLast((m) => m.kind === "result");
  const info = resultInput(result);
  const state = result
    ? info.isError
      ? "failed"
      : "done"
    : run.live
      ? "running"
      : run.done
        ? "done"
        : "stopped";
  useClock(state === "running");
  const from = own[0]?.at ? own[0].at * 1000 : undefined;
  const ms = info.durationMs ?? (state === "running" && from ? Date.now() - from : undefined);
  const tools = own.filter((m) => m.kind === "tool_use").length;
  const at = state === "running" ? latestTool(own) : undefined;
  const what =
    at &&
    (target(at.tool ?? "", (at.input ?? {}) as Record<string, unknown>) || at.text.split("\n")[0]);
  const meta = [count(tools, "tool")];
  if (info.costUsd != null) meta.push(money(info.costUsd, 2));
  if (ms !== undefined) meta.push(formatDuration(ms));
  const said = own.findLast((m) => m.kind === "text" && !m.input?.thinking)?.text;
  const doing = at && `${at.tool}${what ? `: ${rel(what)}` : ""}`;
  return (
    <div className="steps-line run" data-row={run.at}>
      <button type="button" aria-expanded={open} title={run.fid} onClick={() => setOpen(!open)}>
        <Glyph state={state} />
        <span className="run-doing">{doing ?? LABEL[state]}</span>
        <small>{meta.join(", ")}</small>
        <Icon name="chevron-right" />
      </button>
      {said && !open && <Markdown text={said} />}
      {open && (
        <div className="steps-of">
          <Nested
            rows={own.filter((m) => !(m.kind === "result" && gateTexts.has(m.text)))}
            live={run.live}
          />
        </div>
      )}
    </div>
  );
}
export default memo(FeatureRun);
