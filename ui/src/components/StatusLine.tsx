import type { ReactNode } from "react";
import type { UsageBody } from "../../../src/core/wire.ts";
import { type Context, contextPct, contextTip } from "../dock.ts";
import { count, money, tokens } from "../format.ts";
import Shortcuts from "./Shortcuts.tsx";
import { UsageChip } from "./Usage.tsx";

const RING_RADIUS: number = 5;
const CONTEXT_RING_LENGTH: number = 2 * Math.PI * RING_RADIUS;
const CONTEXT_HIGH_PERCENT: number = 80;
const CONTEXT_FULL_PERCENT: number = 95;

function ringClass(percentUsed: number): string {
  if (percentUsed >= CONTEXT_FULL_PERCENT) return "full";
  return percentUsed >= CONTEXT_HIGH_PERCENT ? "high" : "";
}

function ContextMeter({ context }: { context: Context }): ReactNode {
  const percentUsed = contextPct(context);
  return (
    <span className="status-context" title={contextTip(context)}>
      {percentUsed !== undefined && (
        <svg
          viewBox="0 0 14 14"
          width="14"
          height="14"
          aria-hidden
          className={ringClass(percentUsed)}
        >
          <circle cx="7" cy="7" r={RING_RADIUS} className="track" />
          <circle
            cx="7"
            cy="7"
            r={RING_RADIUS}
            className="used"
            strokeDasharray={CONTEXT_RING_LENGTH}
            strokeDashoffset={CONTEXT_RING_LENGTH * (1 - Math.min(percentUsed, 100) / 100)}
          />
        </svg>
      )}
      {percentUsed !== undefined ? `${percentUsed}%` : tokens(context.used)}
    </span>
  );
}

type StatusLineProps = {
  context: Context | null;
  cost: number;
  agents: number;
  usage: UsageBody | null;
  onAgents?: () => void;
};

export default function StatusLine({
  context,
  cost,
  agents,
  usage,
  onAgents,
}: StatusLineProps): ReactNode {
  return (
    <footer className="status">
      {context && <ContextMeter context={context} />}
      {cost > 0 && <span title="What this chat cost">{money(cost)}</span>}
      {agents > 0 && (
        <span className="status-agents">
          {onAgents ? (
            <button type="button" title="Agents of this chat" onClick={onAgents}>
              {count(agents, "agent")}
            </button>
          ) : (
            count(agents, "agent")
          )}
        </span>
      )}
      {usage && <UsageChip usage={usage} />}
      <Shortcuts />
    </footer>
  );
}
