import { memo } from "react";
import { agentInput, agentName, resultInput, subagentDone, taskInput } from "./feed";
import type { TaskSummary } from "../../src/wire.ts";
import type { Trace } from "./types";

const W = 190,
  H = 34,
  GX = 22,
  GY = 10,
  PAD = 8;

export type Node = {
  id: string;
  role: string;
  label?: string;
  meta?: string;
  depends_on: string[];
  status: TaskSummary["status"] | "failed";
};

/** Column = longest dependency chain before the node; rows = order within column. */
function layout(nodes: Node[]) {
  const col = new Map<string, number>();
  const depth = (id: string): number => {
    const known = col.get(id);
    if (known !== undefined) return known;
    const t = nodes.find((x) => x.id === id);
    const d = t?.depends_on.length ? 1 + Math.max(...t.depends_on.map(depth)) : 0;
    col.set(id, d);
    return d;
  };
  const rows = new Map<number, number>();
  const pos = new Map<string, { x: number; y: number }>();
  for (const t of nodes) {
    const c = depth(t.id);
    const r = rows.get(c) ?? 0;
    rows.set(c, r + 1);
    pos.set(t.id, { x: PAD + c * (W + GX), y: PAD + r * (H + GY) });
  }
  return { pos, cols: rows.size, rows: Math.max(0, ...rows.values()) };
}

/** Any small DAG: nodes in dependency columns, parallel nodes stacked in one column. */
export function DagView({ nodes }: { nodes: Node[] }) {
  const { pos, cols, rows } = layout(nodes);
  const width = PAD * 2 + cols * W + (cols - 1) * GX;
  const height = PAD * 2 + rows * H + (rows - 1) * GY;
  return (
    <svg
      className="dag"
      viewBox={`0 0 ${width} ${height}`}
      style={{ width: "100%", maxWidth: width, height: "auto", display: "block" }}
    >
      <title>Task graph</title>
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
      {nodes.flatMap((t) =>
        t.depends_on.map((d) => {
          const a = pos.get(d),
            b = pos.get(t.id);
          if (!a || !b) return null;
          const x1 = a.x + W,
            y1 = a.y + H / 2,
            x2 = b.x,
            y2 = b.y + H / 2;
          const mx = (x1 + x2) / 2;
          return (
            <path
              key={`${d}>${t.id}`}
              className="edge"
              d={`M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`}
              markerEnd="url(#arr)"
            />
          );
        }),
      )}
      {nodes.map((t) => {
        const p = pos.get(t.id);
        if (!p) return null;
        const label = t.label ?? t.id;
        return (
          <svg key={t.id} className={`node ${t.status}`} x={p.x} y={p.y} width={W} height={H}>
            <title>{`${label} · ${t.role} · ${t.status}${t.meta ? ` · ${t.meta}` : ""}`}</title>
            <rect x="1" y="1" width={W - 2} height={H - 2} rx="10" />
            <text x="8" y="14" className="nid">
              {label.length > 18 ? `${label.slice(0, 17)}…` : label}
            </text>
            <text x="8" y="27" className="nmeta">
              <tspan className={`r-${t.role}`}>{t.role}</tspan> {t.meta ?? t.status}
            </text>
          </svg>
        );
      })}
    </svg>
  );
}

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`);

/** The developer's current turn as a fan-out: developer → every subagent it spawned, in parallel.
 *  Per-subagent usage comes from the CLI's task messages (tokens, time); USD is the turn's
 *  total split by tokens (≈), since the CLI prices the turn as a whole. */
export const LeadDag = memo(function LeadDag(p: {
  calls: Trace[];
  tasks: Map<string, Trace>;
  results: Map<string, Trace>;
  turn?: Trace;
  busy: boolean;
}) {
  if (!p.calls.length) return null;
  const turnCost = resultInput(p.turn);
  const nodes: Node[] = [
    {
      id: "developer",
      role: "software-engineer",
      depends_on: [],
      status: p.busy ? "running" : "done",
      meta: p.turn ? p.turn.text : "thinking…",
    },
  ];
  for (const c of p.calls) {
    if (!c.call) continue; // every Agent call has an id; the type does not know
    const name = agentName(c);
    const task = p.tasks.get(c.call);
    const u = taskInput(task);
    const done = subagentDone(task, p.results.get(c.call));
    const failed = done && !!u.status && u.status !== "completed";
    const parts: string[] = [];
    if (u.total_tokens) parts.push(`${k(u.total_tokens)} tok`);
    if (u.duration_ms) parts.push(`${Math.round(u.duration_ms / 1000)}s`);
    if (u.total_tokens && turnCost.cost_usd && turnCost.tokens)
      parts.push(`≈$${((turnCost.cost_usd * u.total_tokens) / turnCost.tokens).toFixed(3)}`);
    nodes.push({
      id: c.call,
      role: name,
      label: agentInput(c).description ?? name,
      depends_on: ["developer"],
      status: failed ? "failed" : done ? "done" : "running",
      meta: parts.join("  ") || (done ? "done" : "running"),
    });
  }
  return <DagView nodes={nodes} />;
});
