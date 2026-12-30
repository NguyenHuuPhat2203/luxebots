import {
  type ComponentType,
  lazy,
  type LazyExoticComponent,
  type ReactNode,
  Suspense,
} from "react";
import type { ChatPaneView } from "../useChatView.ts";
import type { Feed } from "../useFeed.ts";
import { LeadDag } from "./Dag.tsx";
import TeamStrip from "./TeamStrip.tsx";

type OfficeInput = Pick<Feed, "subscribe"> & { rateLimit: Feed["rate"] };

const Office: LazyExoticComponent<ComponentType<OfficeInput>> = lazy(
  () => import("../office/Office.tsx"),
);

type OfficePaneProps = {
  feed: Pick<Feed, "subscribe" | "rate">;
  view: Pick<
    ChatPaneView,
    "activity" | "leadBusy" | "turnCalls" | "tasks" | "results" | "turnResult"
  >;
};

export default function OfficePane({ feed, view }: OfficePaneProps): ReactNode {
  const { subscribe, rate } = feed;
  const { activity, leadBusy, turnCalls, tasks, results, turnResult } = view;
  return (
    <section className="stage">
      <Suspense fallback={null}>
        <Office subscribe={subscribe} rateLimit={rate} />
      </Suspense>
      <div className="office-overlay">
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
