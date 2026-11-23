import { memo, type ReactNode, useMemo, useState } from "react";
import {
  type Block,
  clip,
  entries,
  fmtDur,
  fmtTok,
  foldTasks,
  linesOf,
  sameTasks,
  type TaskRow,
  taskFooter,
  taskRow,
  taskState,
  taskTitle,
} from "../blocks.ts";
import { colorFor } from "../office/colors";
import Transcript, { Prose } from "../Transcript";
import { ROLES, type Trace } from "../types.ts";
import BlockView from "./BlockView";
import { Bar, Body, dash, Glyph, Lines, More, useClock, useExpand, useRel } from "./Frame";
import ThoughtView from "./Thought";
import { ReadGroupView } from "./read";

const FOLD = 4; // subagent rows before the fold
const OUT = { fold: 3, open: 12 }; // result lines under a finished row
const ERR_FOLD = 1; // a failed row shows its first error line until opened
const NO_STEPS: ReadonlyMap<string, Trace[]> = new Map();

/** `>>>` while something runs under the bar (the Task block's mark), else the state's own mark. */
export function RunMark({ state }: { state: "running" | "failed" | "cancelled" | "done" }) {
  return state === "running" ? (
    <span className="gl sym" role="img" aria-label="running">
      {">>>"}
    </span>
  ) : (
    <Glyph state={state} />
  );
}

/** A subagent's or a run's own lines as blocks, drawn as the transcript draws them (reads grouped, thinking folded),
 *  one level in. `live`: it still runs. */
export function Nested({ rows, live }: { rows: readonly Trace[]; live: boolean }) {
  const es = useMemo(
    () =>
      entries(
        rows.map((s) => (s.parent ? { ...s, parent: undefined } : s)),
        live,
      ),
    [rows, live],
  );
  let speaker = "";
  return (
    <div className="nest">
      {es.map((e, i) => {
        if ("rows" in e) return null;
        if (e.type === "block") return <BlockView key={e.key} b={e} />;
        if (e.type === "reads") {
          return (
            <div key={e.key} className="blk-wrap">
              <ReadGroupView blocks={e.blocks} />
            </div>
          );
        }
        if (e.type === "tasks") {
          return (
            <div key={e.key} className="blk-wrap">
              <TaskView id={e.key} blocks={e.blocks} steps={NO_STEPS} live={live} />
            </div>
          );
        }
        if (e.type === "thought") return <ThoughtView key={e.key} t={e} />;
        if (e.type !== "trace") return null;
        if (e.kind === "text") {
          const head = speaker !== e.role;
          speaker = e.role;
          return <Prose key={e.id ?? `n${i}`} m={e} head={head} />;
        }
        return <Transcript key={e.id ?? `n${i}`} m={e} />;
      })}
    </div>
  );
}

/** An agent's name in its colour: a role's own, a custom agent's from the hash of its name (never gold, never violet). */
export const AgentName = ({ name }: { name: string }) =>
  (ROLES as string[]).includes(name) ? (
    <span className={`r-${name}`}>{name}</span>
  ) : (
    <span style={{ color: colorFor(name) }}>{name}</span>
  );

const MARK = { running: "running", done: "done", failed: "failed", stopped: "cancelled" } as const;
const LABEL: Record<TaskRow["state"], string> = {
  running: "",
  done: " [done]",
  failed: " [failed]",
  stopped: " [stopped]",
};

/** One subagent: its row, the tool it runs now (while it runs) or the first lines of its answer (once done), and under the
 *  row, when its name is clicked, its own blocks. */
function Row({ row, steps, live }: { row: TaskRow; steps: readonly Trace[]; live: boolean }) {
  const [shown, show] = useState(false);
  const { open, expand } = useExpand(row.key);
  const rel = useRel();
  const lines = row.state === "running" ? [] : linesOf(row.text);
  const cut = clip(lines, open ? OUT.open : row.state === "failed" ? ERR_FOLD : OUT.fold);
  const meta: ReactNode[] = [`${row.tools} ${row.tools === 1 ? "tool" : "tools"}`];
  if (row.req) meta.push(`${row.req} req`);
  if (row.tok) meta.push(`${fmtTok(row.tok)} tok`);
  if (row.ms !== undefined) meta.push(fmtDur(row.ms));
  return (
    <div className="trow">
      <div className="ln">
        <Glyph state={MARK[row.state]} />{" "}
        <button
          type="button"
          className="row-toggle name"
          aria-expanded={shown}
          onClick={() => show(!shown)}
        >
          <AgentName name={row.name} />
        </button>
        {row.desc && <span className="muted">: {row.desc}</span>}
        <span className="blk-dim">
          {LABEL[row.state]} - {dash(meta)}
        </span>
      </div>
      {row.tool && (
        <div className="ln blk-dim trow-sub">
          {"'- "}
          {row.tool.name}
          {row.tool.target && `: ${rel(row.tool.target)}`}
          {row.tool.ms !== undefined && ` - ${fmtDur(row.tool.ms)}`}
        </div>
      )}
      {cut.shown.length > 0 && (
        <div className="trow-out">
          <Lines lines={cut.shown} cls={row.state === "failed" ? "ln err" : "ln"} />
          {cut.hidden > 0 && <More text={`… +${cut.hidden} more lines`} onOpen={expand} />}
        </div>
      )}
      {shown && <Nested rows={steps} live={row.state === "running" && live} />}
    </div>
  );
}

/** The Task block: one frame for the subagents of a batch of `Agent` calls. `steps` = what each ran (`parent` = its call),
 *  `live` = the chat's turn runs. Folded it keeps `FOLD` rows, failures first and what runs last (Ctrl+O, or its mark, opens
 *  all); the bottom bar sums up. */
function TaskView({
  id,
  blocks,
  steps,
  live,
}: {
  id: string;
  blocks: Block[];
  steps: ReadonlyMap<string, Trace[]>;
  live: boolean;
}) {
  const { open, expand } = useExpand(id);
  const now = Date.now();
  const rows = blocks.map((b) => taskRow(b, steps.get(b.call) ?? [], now, live));
  const state = taskState(rows);
  useClock(state === "running");
  const fold = foldTasks(rows, open ? rows.length : FOLD);
  return (
    <div className={`blk st-${state}`}>
      <Bar>
        <RunMark state={state} /> {taskTitle(rows)}
      </Bar>
      <Body>
        {fold.shown.map((r) => (
          <Row key={r.key} row={r} steps={steps.get(r.call) ?? []} live={live} />
        ))}
        {fold.hidden > 0 && (
          <More
            text={`… ${fold.hidden} more agents (${fold.done} done - ${fold.running} running)`}
            onOpen={expand}
          />
        )}
      </Body>
      <Bar dim>{taskFooter(rows, now)}</Bar>
    </div>
  );
}
export default memo(TaskView, sameTasks);
