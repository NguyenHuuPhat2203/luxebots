import { lazy, Suspense } from "react";
import type { ChatPaneView } from "../useChatView";
import type { Feed } from "../useFeed";
import { LeadDag } from "./Dag";
import TeamStrip from "./TeamStrip";

const Office = lazy(() => import("../office/Office")); // three.js loads as its own chunk, after the page

/** The Office pane: the 3D office, and over it the team strip, the lead's fan-out of the turn and the quota notice. */
export default function OfficePane(p: {
  feed: Pick<Feed, "subscribe" | "rate">;
  view: Pick<
    ChatPaneView,
    "activity" | "leadBusy" | "turnCalls" | "tasks" | "results" | "turnResult"
  >;
}) {
  const { subscribe, rate } = p.feed;
  const { activity, leadBusy, turnCalls, tasks, results, turnResult } = p.view;
  return (
    <section className="stage">
      <Suspense fallback={null}>
        <Office subscribe={subscribe} rate={rate} />
      </Suspense>
      <div className="hud">
        <TeamStrip activity={activity} leadBusy={leadBusy} />
        {turnCalls.length > 0 && (
          <LeadDag
            calls={turnCalls}
            tasks={tasks}
            results={results}
            turn={turnResult}
            busy={leadBusy}
          />
        )}
        {rate?.status === "rejected" && (
          <span className="chip failed">Quota hit, waiting for the reset</span>
        )}
      </div>
    </section>
  );
}
