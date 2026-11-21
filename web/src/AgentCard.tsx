import { memo, useState } from "react";
import Icon from "./Icon";
import Transcript from "./Transcript";
import type { Trace } from "./types";

const TERMINAL: Record<string, true> = { completed: true, failed: true, killed: true, stopped: true };

/** One `Agent` tool call = one spawned subagent. `steps` ran inside it (`parent === call`),
 *  `task` is the CLI's latest progress/summary line, `result` the tool_result. Background
 *  agents return an ack (input.async) at once: then only a terminal `task` ends the card. */
function AgentCard(p: { call: Trace; steps: Trace[]; task?: Trace; result?: Trace }) {
  const [open, setOpen] = useState(false);
  const input = (p.call.input ?? {}) as { subagent_type?: string; description?: string };
  const name = input.subagent_type ?? "agent";
  const status = (p.task?.input as { status?: string; last_tool?: string } | undefined) ?? {};
  const async_ = (p.result?.input as { async?: boolean } | null | undefined)?.async === true;
  const done = !!TERMINAL[status.status ?? ""] || (!!p.result && !async_);
  const failed = done && status.status !== undefined && status.status !== "completed";
  const summary = done ? (status.status === "completed" ? p.task?.text : p.result?.text) ?? "" : "";
  const steps = p.steps.map((s) => ({ ...s, role: name }));
  const visible = open ? steps : steps.slice(-2);
  return (
    <div className={"agent " + (done ? (failed ? "failed" : "done") : "running")} data-row={p.call.id}>
      <div className="agent-head" onClick={() => setOpen(!open)}>
        <span className={"avatar r-" + name}>{name.slice(0, 2)}</span>
        <b>{name}</b>
        <span className="agent-desc">{input.description}</span>
        <span className="agent-status">
          {done ? (
            <><Icon name={failed ? "x" : "check"} /> {failed ? status.status : "done"}, {steps.length} steps</>
          ) : (
            <>
              <span className="dot" />
              {p.task?.text && p.task.input && status.last_tool ? p.task.text : "thinking…"}
            </>
          )}
        </span>
      </div>
      {(!done || open) && visible.length > 0 && (
        <div className="agent-steps">
          {!open && steps.length > 2 && <div className="line dim">… {steps.length - 2} earlier steps</div>}
          {visible.map((s, i) => <Transcript key={s.id ?? "s" + i} m={s} />)}
        </div>
      )}
      {done && summary && (
        <div className="agent-result">{open || summary.length <= 240 ? summary : summary.slice(0, 240) + "…"}</div>
      )}
    </div>
  );
}
export default memo(AgentCard);
