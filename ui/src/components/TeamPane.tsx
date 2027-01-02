import { type ReactNode, useMemo } from "react";
import type { FeatureSummary } from "../../../src/core/wire.ts";
import { post } from "../api.ts";
import { type WaitingSlip, waitingSlips } from "../chat_list.ts";
import type { Act, JobRow } from "../job_rows.ts";
import type { ChatPaneView } from "../useChatView.ts";
import type { Feed } from "../useFeed.ts";
import type { Nav } from "../useNav.ts";
import MetricsCard from "./MetricsCard.tsx";
import TeamBoard from "./TeamBoard.tsx";

const RESTED_STATES: readonly string[] = ["halted", "deployed", "declined"];

function isShipping(feature: FeatureSummary): boolean {
  if (feature.state === "halted") return false;
  return (
    feature.mergeRequest != null || feature.state === "shipping" || feature.state === "ship_failed"
  );
}

type FeatureGroups = {
  shipping: FeatureSummary[];
  halted: FeatureSummary[];
  working: FeatureSummary[];
};

function groupFeatures(features: readonly FeatureSummary[]): FeatureGroups {
  return {
    shipping: features.filter(isShipping),
    halted: features.filter((feature) => feature.state === "halted"),
    working: features.filter(
      (feature) => !isShipping(feature) && !RESTED_STATES.includes(feature.state),
    ),
  };
}

type TeamPaneProps = {
  feed: Pick<Feed, "features" | "slips" | "chats" | "notify" | "subscribe">;
  nav: Pick<Nav, "selected" | "jumpTo">;
  view: Pick<ChatPaneView, "progress" | "rows">;
  admin: boolean;
  openSlip: (id: string, chat: string | null) => void;
};

export default function TeamPane({ feed, nav, view, admin, openSlip }: TeamPaneProps): ReactNode {
  const { features, slips, chats, notify } = feed;
  const { selected, jumpTo } = nav;
  const waiting = useMemo(() => waitingSlips(slips, features, chats), [slips, features, chats]);
  const groups = useMemo(() => groupFeatures(features), [features]);
  const actOnFeature = async (
    featureId: string,
    action: "retry" | "fix" | "cancel" | "urgent",
    urgent: boolean,
  ): Promise<void> => {
    const reply = await post(`/api/features/${featureId}/${action}`, { reason: "", on: urgent });
    if (!reply.ok) notify(selected, reply.error);
  };
  const actOnAgent = async (row: JobRow, action: Act, text: string): Promise<string | null> => {
    if (!row.act) return "nothing to act on";
    const reply = await post<{ note?: string }>(`/api/agents/${action}`, { ...row.act, text });
    if (!reply.ok) return reply.error;
    if (reply.body.note) notify(selected, reply.body.note);
    return null;
  };
  return (
    <TeamBoard
      {...groups}
      waiting={waiting}
      onOpen={(slip: WaitingSlip): void => openSlip(slip.id, slip.chat)}
      onRetry={(featureId: string): void => void actOnFeature(featureId, "retry", false)}
      onFix={(featureId: string): void => void actOnFeature(featureId, "fix", false)}
      onCancel={(featureId: string): void => void actOnFeature(featureId, "cancel", false)}
      onUrgent={(featureId: string, urgent: boolean): void =>
        void actOnFeature(featureId, "urgent", urgent)
      }
      todos={view.progress}
      rows={view.rows}
      onJump={jumpTo}
      onAct={admin ? actOnAgent : undefined}
    >
      <MetricsCard
        subscribe={feed.subscribe}
        onRefused={(reason: string): void => notify(selected, reason)}
      />
    </TeamBoard>
  );
}
