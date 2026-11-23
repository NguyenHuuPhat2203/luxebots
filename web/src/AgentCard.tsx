import { memo, useState } from "react";
import Avatar from "./Avatar";
import { agentInput, agentName, fmtSecs, subagentState, taskInput } from "./feed";
import Icon from "./Icon";
import Transcript from "./Transcript";
import type { Trace } from "./types";
import { useNow } from "./useNow";

/** One `Agent` tool call = one spawned subagent. `steps` ran inside it (`parent === call`),
 *  `task` is the CLI's latest progress/summary line, `result` the tool_result. Background
 *  agents return an ack (input.async) at once: then only a terminal `task` ends the card.
 *  A compact row (avatar, name, state mark, time, the step in progress); it opens into its steps. */
function AgentCard(p: { call: Trace; steps: Trace[]; task?: Trace; result?: Trace }) {
  const [open, setOpen] = useState(false);
  const [t0] = useState(Date.now);
  const input = agentInput(p.call);
  const name = agentName(p.call);
  const status = taskInput(p.task);
  const state = subagentState(p.task, p.result);
  const done = state !== "running";
  const failed = state === "failed";
  const now = useNow(!done);
  const from = p.call.at ? p.call.at * 1000 : t0;
  const took =
    status.duration_ms ??
    (p.call.at && (p.task?.at ?? p.result?.at)
      ? ((p.task?.at ?? p.result?.at ?? 0) - p.call.at) * 1000
      : undefined);
  const summary = done
    ? ((status.status === "completed" ? p.task?.text : p.result?.text) ?? "")
    : "";
  const steps = p.steps.map((s) => ({ ...s, role: name }));
  const visible = open ? steps : steps.slice(-2);
  return (
    <div className={`agent ${state}`} data-row={p.call.id}>
      <button
        type="button"
        className="agent-head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Avatar name={name} />
        <b className={`r-${name}`}>{name}</b>
        <span className="agent-desc">{input.description}</span>
        <span className="agent-status">
          {done ? (
            <>
              <span className={failed ? "mark failed" : "mark done"}>
                <Icon name={failed ? "circle-x" : "circle-check"} />
              </span>
              {failed ? status.status : "done"}
              <span>{steps.length} steps</span>
              {took !== undefined && <span>{fmtSecs(took)}</span>}
            </>
          ) : (
            <>
              <span className="spin">
                <Icon name="loader-circle" />
              </span>
              <span className="agent-now">
                {p.task?.text && p.task.input && status.last_tool ? p.task.text : "thinking…"}
              </span>
              <span>{fmtSecs(Math.max(0, now - from))}</span>
            </>
          )}
        </span>
      </button>
      {(!done || open) && visible.length > 0 && (
        <div className="agent-steps">
          {!open && steps.length > 2 && (
            <div className="line dim">… {steps.length - 2} earlier steps</div>
          )}
          {visible.map((s, i) => (
            <Transcript key={s.id ?? `s${i}`} m={s} />
          ))}
        </div>
      )}
      {done && summary && (
        <div className="agent-result">
          {open || summary.length <= 240 ? summary : `${summary.slice(0, 240)}…`}
        </div>
      )}
    </div>
  );
}
export default memo(AgentCard);
