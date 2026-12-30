import { type Context, contextPct, contextTip } from "../dock.ts";
import { count, money, tokens } from "../format.ts";
import type { UsageBody } from "../../../src/core/wire.ts";
import Shortcuts from "./Shortcuts.tsx";
import { UsageChip } from "./Usage.tsx";

const RING = 2 * Math.PI * 5; // the circle's length, r = 5

/** Under the composer, small and muted: how full the context is, what the chat cost, how many agents it has (it opens their
 *  list, where the page has one), what they use of the computer while they work, and the button that lists the keys. Each part shows only when there is something to say. */
export default function StatusLine(p: {
  context: Context | null;
  cost: number;
  agents: number;
  usage: UsageBody | null;
  onAgents?: () => void;
}) {
  const pct = p.context ? contextPct(p.context) : undefined;
  return (
    <footer className="status">
      {p.context && (
        <span className="status-context" title={contextTip(p.context)}>
          {pct !== undefined && (
            <svg
              viewBox="0 0 14 14"
              width="14"
              height="14"
              aria-hidden
              className={pct >= 95 ? "full" : pct >= 80 ? "high" : ""}
            >
              <circle cx="7" cy="7" r="5" className="track" />
              <circle
                cx="7"
                cy="7"
                r="5"
                className="used"
                strokeDasharray={RING}
                strokeDashoffset={RING * (1 - Math.min(pct, 100) / 100)}
              />
            </svg>
          )}
          {pct !== undefined ? `${pct}%` : tokens(p.context.used)}
        </span>
      )}
      {p.cost > 0 && <span title="What this chat cost">{money(p.cost)}</span>}
      {p.agents > 0 && (
        <span className="status-agents">
          {p.onAgents ? (
            <button type="button" title="Agents of this chat" onClick={p.onAgents}>
              {count(p.agents, "agent")}
            </button>
          ) : (
            count(p.agents, "agent")
          )}
        </span>
      )}
      {p.usage && <UsageChip usage={p.usage} />}
      <Shortcuts />
    </footer>
  );
}
