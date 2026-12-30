import { memo, type ReactNode } from "react";
import type { TaskSummary, RunState } from "../../../src/core/wire.ts";
import { agentInput, agentName, resultInput, subagentState, taskInput } from "../feed.ts";
import { money, tokens } from "../format.ts";
import type { TraceMessage } from "../types.ts";

const NODE_WIDTH_PX = 190;
const NODE_HEIGHT_PX = 34;
const COLUMN_GAP_PX = 22;
const ROW_GAP_PX = 10;
const PADDING_PX = 8;
const LABEL_CHARS = 18;

type DagNode = {
  id: string;
  role: string;
  label?: string;
  meta?: string;
  dependsOn: string[];
  status: TaskSummary["status"] | RunState;
};

type Position = { x: number; y: number };
type Layout = { positions: Map<string, Position>; columns: number; rows: number };

function layout(nodes: DagNode[]): Layout {
  const byId = new Map(nodes.map((node: DagNode) => [node.id, node]));
  const columnOf = new Map<string, number>();
  const depth = (id: string): number => {
    const known = columnOf.get(id);
    if (known !== undefined) return known;
    const node = byId.get(id);
    const column = node?.dependsOn.length ? 1 + Math.max(...node.dependsOn.map(depth)) : 0;
    columnOf.set(id, column);
    return column;
  };
  const rowsPerColumn = new Map<number, number>();
  const positions = new Map<string, Position>();
  for (const node of nodes) {
    const column = depth(node.id);
    const row = rowsPerColumn.get(column) ?? 0;
    rowsPerColumn.set(column, row + 1);
    positions.set(node.id, {
      x: PADDING_PX + column * (NODE_WIDTH_PX + COLUMN_GAP_PX),
      y: PADDING_PX + row * (NODE_HEIGHT_PX + ROW_GAP_PX),
    });
  }
  const rows = Math.max(0, ...rowsPerColumn.values());
  return { positions, columns: rowsPerColumn.size, rows };
}

type EdgeProps = { start: Position; end: Position };

function DagEdge({ start, end }: EdgeProps): ReactNode {
  const startX = start.x + NODE_WIDTH_PX;
  const startY = start.y + NODE_HEIGHT_PX / 2;
  const endY = end.y + NODE_HEIGHT_PX / 2;
  const middleX = (startX + end.x) / 2;
  return (
    <path
      className="edge"
      d={`M${startX} ${startY} C${middleX} ${startY} ${middleX} ${endY} ${end.x} ${endY}`}
      markerEnd="url(#arr)"
    />
  );
}

function DagBox({ node, position }: { node: DagNode; position: Position }): ReactNode {
  const label = node.label ?? node.id;
  return (
    <svg
      className={`node ${node.status}`}
      x={position.x}
      y={position.y}
      width={NODE_WIDTH_PX}
      height={NODE_HEIGHT_PX}
    >
      <title>{`${label} · ${node.role} · ${node.status}${node.meta ? ` · ${node.meta}` : ""}`}</title>
      <rect x="1" y="1" width={NODE_WIDTH_PX - 2} height={NODE_HEIGHT_PX - 2} rx="10" />
      <text x="8" y="14" className="node-id">
        {label.length > LABEL_CHARS ? `${label.slice(0, LABEL_CHARS - 1)}…` : label}
      </text>
      <text x="8" y="27" className="node-meta">
        <tspan className={`role-${node.role}`}>{node.role}</tspan> {node.meta ?? node.status}
      </text>
    </svg>
  );
}

const ArrowMarker = (): ReactNode => (
  <defs>
    <marker
      id="arr"
      viewBox="0 0 10 10"
      refX="10"
      refY="5"
      markerWidth="7"
      markerHeight="7"
      orient="auto"
    >
      <path d="M0 0L10 5L0 10z" fill="var(--muted)" />
    </marker>
  </defs>
);

function DagView({ nodes }: { nodes: DagNode[] }): ReactNode {
  const { positions, columns, rows } = layout(nodes);
  const width = PADDING_PX * 2 + columns * NODE_WIDTH_PX + (columns - 1) * COLUMN_GAP_PX;
  const height = PADDING_PX * 2 + rows * NODE_HEIGHT_PX + (rows - 1) * ROW_GAP_PX;
  return (
    <svg
      className="dag"
      viewBox={`0 0 ${width} ${height}`}
      style={{ width: "100%", maxWidth: width, height: "auto", display: "block" }}
    >
      <title>Task graph</title>
      <ArrowMarker />
      {nodes.flatMap((node: DagNode) =>
        node.dependsOn.map((dependency: string) => {
          const start = positions.get(dependency);
          const end = positions.get(node.id);
          if (!start || !end) return null;
          return <DagEdge key={`${dependency}>${node.id}`} start={start} end={end} />;
        }),
      )}
      {nodes.map((node: DagNode) => {
        const position = positions.get(node.id);
        return position && <DagBox key={node.id} node={node} position={position} />;
      })}
    </svg>
  );
}

type TurnCost = ReturnType<typeof resultInput>;

function estimateSubagentCost(tokensUsed: number, turn: TurnCost): number | null {
  if (!tokensUsed || !turn.costUsd || !turn.tokens) return null;
  return (turn.costUsd * tokensUsed) / turn.tokens;
}

type Turn = {
  tasks: Map<string, TraceMessage>;
  results: Map<string, TraceMessage>;
  cost: TurnCost;
};

function subagentNode(call: TraceMessage, callId: string, turn: Turn): DagNode {
  const name = agentName(call);
  const task = turn.tasks.get(callId);
  const usage = taskInput(task);
  const state = subagentState(task, turn.results.get(callId));
  const parts: string[] = [];
  if (usage.totalTokens) parts.push(`${tokens(usage.totalTokens)} tok`);
  if (usage.durationMs) parts.push(`${Math.round(usage.durationMs / 1000)}s`);
  const cost = estimateSubagentCost(usage.totalTokens ?? 0, turn.cost);
  if (cost !== null) parts.push(`≈${money(cost, 3)}`);
  return {
    id: callId,
    role: name,
    label: agentInput(call).description ?? name,
    dependsOn: ["developer"],
    status: state,
    meta: parts.join("  ") || state,
  };
}

type LeadDagProps = {
  calls: TraceMessage[];
  tasks: Map<string, TraceMessage>;
  results: Map<string, TraceMessage>;
  turn?: TraceMessage;
  busy: boolean;
};

function LeadDagView({ calls, tasks, results, turn, busy: isBusy }: LeadDagProps): ReactNode {
  if (!calls.length) return null;
  const turnData: Turn = { tasks, results, cost: resultInput(turn) };
  const developer: DagNode = {
    id: "developer",
    role: "software-engineer",
    dependsOn: [],
    status: isBusy ? "running" : "done",
    meta: turn ? turn.text : "thinking…",
  };
  const subagents = calls.flatMap((call: TraceMessage) =>
    call.call ? [subagentNode(call, call.call, turnData)] : [],
  );
  return <DagView nodes={[developer, ...subagents]} />;
}
export const LeadDag = memo(LeadDagView);
