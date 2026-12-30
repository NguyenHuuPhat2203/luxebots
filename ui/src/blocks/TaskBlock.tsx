import { memo, type ReactNode, useMemo, useState } from "react";
import {
  clipRows,
  type Entry,
  entriesOf,
  foldTasks,
  formatDuration,
  sameTasks,
  splitLines,
  subagentRow,
  type TaskRow,
  type ToolBlock,
  taskFooter,
  taskState,
  taskTitle,
} from "../blocks.ts";
import { Elapsed, SlowElapsed } from "../components/Elapsed.tsx";
import TraceLine, { Prose } from "../components/TraceLine.tsx";
import { openStepOf } from "../feed.ts";
import { count, tokens } from "../format.ts";
import { colorOf } from "../office/colors.ts";
import { ROLES, type TraceMessage } from "../types.ts";
import BlockView from "./BlockView.tsx";
import { useClock } from "./clock.ts";
import { useExpand } from "./expansion.tsx";
import {
  BlockBody,
  ExpandButton,
  Frame,
  Glyph,
  joinWithDashes,
  lead,
  TextLines,
} from "./Frame.tsx";
import { useRel } from "./openers.ts";
import { ReadGroupView } from "./ReadBlock.tsx";
import ThoughtView from "./Thought.tsx";

const ROW_FOLD_COUNT = 4;
const RESULT_LINES = { fold: 3, open: 12 };
const FAILED_FOLD_LINES = 1;
const NO_STEPS: ReadonlyMap<string, TraceMessage[]> = new Map();
const NO_ROWS: readonly TraceMessage[] = [];

type NestedProps = { rows: readonly TraceMessage[]; live: boolean };

export function Nested({ rows, live: isLive }: NestedProps): ReactNode {
  const entryList = useMemo(
    (): Entry[] =>
      entriesOf(
        rows.map((row: TraceMessage) => (row.parent ? { ...row, parent: undefined } : row)),
        isLive,
      ),
    [rows, isLive],
  );
  let speaker = "";
  return (
    <div className="nest">
      {entryList.map((entry: Entry, index: number) => {
        if (entry.type === "run") return null;
        if (entry.type === "trace" && entry.kind === "text") {
          const head = speaker !== entry.role;
          speaker = entry.role;
          return <Prose key={entry.id ?? `n${index}`} message={entry} hasHeader={head} />;
        }
        if (entry.type === "trace")
          return <TraceLine key={entry.id ?? `n${index}`} message={entry} />;
        return <NestedEntry key={"key" in entry ? entry.key : index} entry={entry} live={isLive} />;
      })}
    </div>
  );
}

function NestedEntry({ entry, live: isLive }: { entry: Entry; live: boolean }): ReactNode {
  if (!("type" in entry)) return null;
  if (entry.type === "block") return <BlockView block={entry} />;
  if (entry.type === "thought") return <ThoughtView thought={entry} />;
  if (entry.type === "reads") {
    return (
      <div className="block-wrap">
        <ReadGroupView blocks={entry.blocks} />
      </div>
    );
  }
  if (entry.type !== "tasks") return null;
  return (
    <div className="block-wrap">
      <Tasks id={entry.key} blocks={entry.blocks} steps={NO_STEPS} live={isLive} />
    </div>
  );
}

const AgentName = ({ name }: { name: string }): ReactNode =>
  (ROLES as readonly string[]).includes(name) ? (
    <span className={`role-${name}`}>{name}</span>
  ) : (
    <span style={{ color: colorOf(name) }}>{name}</span>
  );

const STATE_SUFFIX: Record<TaskRow["state"], string> = {
  running: "",
  done: "",
  failed: " failed",
  stopped: " stopped",
};

function rowTime(row: TaskRow): ReactNode {
  if (row.state === "running" && row.start) return <Elapsed sinceMs={row.start} />;
  return row.durationMs === undefined ? null : formatDuration(row.durationMs);
}

function rowFacts(row: TaskRow): ReactNode[] {
  const facts: ReactNode[] = [count(row.tools, "tool")];
  if (row.requests) facts.push(`${row.requests} req`);
  if (row.tokens) facts.push(`${tokens(row.tokens)} tok`);
  const time = rowTime(row);
  if (time !== null) facts.push(time);
  return facts;
}

type CurrentToolProps = { row: TaskRow; steps: readonly TraceMessage[] };

function CurrentTool({ row, steps }: CurrentToolProps): ReactNode {
  const rel = useRel();
  if (!row.tool) return null;
  const startedAt = openStepOf(steps)?.at;
  return (
    <div className="code-line block-dim task-row-detail">
      {lead("'- ")}
      {row.tool.name}
      {row.tool.target && `: ${rel(row.tool.target)}`}
      {startedAt !== undefined && <SlowElapsed sinceMs={startedAt * 1000} />}
    </div>
  );
}

function RowOutput({ row }: { row: TaskRow }): ReactNode {
  const { open, expand } = useExpand(row.key);
  const lines = row.state === "running" ? [] : splitLines(row.text);
  const foldedMax = row.state === "failed" ? FAILED_FOLD_LINES : RESULT_LINES.fold;
  const { shown, hidden } = clipRows(lines, open ? RESULT_LINES.open : foldedMax);
  if (shown.length === 0) return null;
  return (
    <div className="task-row-output">
      <TextLines
        lines={shown}
        lineClass={row.state === "failed" ? "code-line error" : "code-line"}
      />
      {hidden > 0 && <ExpandButton text={`… +${hidden} more lines`} onOpen={expand} />}
    </div>
  );
}

type SubagentRowProps = { row: TaskRow; steps: readonly TraceMessage[]; live: boolean };

function SubagentRowView({ row, steps, live: isLive }: SubagentRowProps): ReactNode {
  const [stepsOpen, setStepsOpen] = useState(false);
  return (
    <div className="task-row">
      <div className="code-line">
        <Glyph state={row.state} />{" "}
        <button
          type="button"
          className="row-toggle name"
          aria-expanded={stepsOpen}
          onClick={(): void => setStepsOpen(!stepsOpen)}
        >
          <AgentName name={row.name} />
        </button>
        {row.description && <span className="muted">: {row.description}</span>}
        <span className="block-dim">
          {STATE_SUFFIX[row.state]} - {joinWithDashes(rowFacts(row))}
        </span>
      </div>
      <CurrentTool row={row} steps={steps} />
      <RowOutput row={row} />
      {stepsOpen && <Nested rows={steps} live={row.state === "running" && isLive} />}
    </div>
  );
}
const SubagentRow = memo(SubagentRowView);

function RunningFooter({ rows }: { rows: readonly TaskRow[] }): ReactNode {
  useClock(true);
  return taskFooter(rows, Date.now());
}

type TasksProps = {
  id: string;
  blocks: ToolBlock[];
  steps: ReadonlyMap<string, TraceMessage[]>;
  live: boolean;
};

function Tasks({ id, blocks, steps, live: isLive }: TasksProps): ReactNode {
  const { open, expand } = useExpand(id);
  const rows = useMemo(
    (): TaskRow[] =>
      blocks.map((block: ToolBlock) =>
        subagentRow(block, steps.get(block.call) ?? [], Date.now(), isLive),
      ),
    [blocks, steps, isLive],
  );
  const state = taskState(rows);
  const isTicking = state === "running" && rows.some((row: TaskRow): boolean => !!row.start);
  const fold = foldTasks(rows, open ? rows.length : ROW_FOLD_COUNT);
  return (
    <Frame
      state={state}
      head={taskTitle(rows)}
      foot={isTicking ? <RunningFooter rows={rows} /> : taskFooter(rows, Date.now())}
    >
      <BlockBody>
        {fold.shown.map((row: TaskRow) => (
          <SubagentRow
            key={row.key}
            row={row}
            steps={steps.get(row.call) ?? NO_ROWS}
            live={isLive}
          />
        ))}
        {fold.hidden > 0 && (
          <ExpandButton
            text={`… ${fold.hidden} more agents (${fold.done} done - ${fold.running} running)`}
            onOpen={expand}
          />
        )}
      </BlockBody>
    </Frame>
  );
}
export default memo(Tasks, sameTasks);
