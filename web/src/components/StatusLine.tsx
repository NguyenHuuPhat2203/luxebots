import { type Context, contextPct, contextTip } from "../dock.ts";
import { money, tokens } from "../fmt.ts";
import Icon from "./Icon.tsx";
import { quotaText } from "../shared.tsx";
import Shortcuts from "./Shortcuts.tsx";
import type { RateLimit } from "../../../src/core/wire.ts";

const RING = 2 * Math.PI * 5; // the circle's length, r = 5

/** Under the composer, 11px and muted: the repo, how full the context is, what the chat cost, the quota, `AG N` (the
 *  agents of the chat; it opens their table) and the `?` that lists the keys. Each part shows only when there is
 *  something to say. */
export default function StatusLine(p: {
  repo: string;
  context: Context | null;
  cost: number;
  rate: RateLimit | null;
  agents: number;
  onAgents: () => void;
}) {
  const pct = p.context ? contextPct(p.context) : undefined;
  const quota =
    p.rate?.status === "rejected"
      ? "quota hit"
      : p.rate?.utilization != null
        ? `quota ${quotaText(p.rate)}`
        : "";
  return (
    <footer className="status">
      {p.repo && (
        <span className="status-repo" title={p.repo}>
          <Icon name="git-branch" />
          {p.repo}
        </span>
      )}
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
      {quota && (
        <span
          className={p.rate?.status === "rejected" ? "status-quota rejected" : "status-quota"}
          title={[
            `Quota, ${p.rate?.type?.replaceAll("_", " ") ?? "subscription"}`,
            p.rate?.resets_at
              ? `resets ${new Date(p.rate.resets_at * 1000).toLocaleTimeString()}`
              : "",
          ]
            .filter(Boolean)
            .join(", ")}
        >
          {quota}
        </span>
      )}
      {p.agents > 0 && (
        <span className="status-agents">
          <button type="button" title="Agents of this chat" onClick={p.onAgents}>
            AG {p.agents}
          </button>
        </span>
      )}
      <Shortcuts />
    </footer>
  );
}
