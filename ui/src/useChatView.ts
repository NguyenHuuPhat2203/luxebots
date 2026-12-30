import { useEffect, useMemo } from "react";
import type { FeatureSummary } from "../../src/core/wire.ts";
import { unasked } from "./chat_list";
import { latestTodos, sentLines, showProgress } from "./dock";
import { chatView, ownedFeatures } from "./feed";
import { agentsOf, type JobRow, jobRows } from "./job_rows";
import { FEEDS } from "./types";
import type { Feed } from "./useFeed";
import { useStableList } from "./useStableList";

type Reading = ReturnType<typeof chatView>;

export type ChatPaneView = Reading & {
  fids: ReturnType<typeof ownedFeatures>;
  turnRuns: boolean;
  rows: JobRow[];
  agentCount: number;
  history: string[];
  progress: ReturnType<typeof latestTodos>;
  feature: FeatureSummary | null;
  toStart: boolean;
  fresh: boolean;
};

type Work = Pick<ChatPaneView, "rows" | "agentCount">;

function useWork(feed: Feed, selected: string, view: Reading): Work {
  const { features, checkJobs } = feed;
  const turnRuns = feed.turns.running.has(selected);
  const { items, steps, tasks, results, turnResult } = view;
  const rows = useMemo(
    () =>
      jobRows({
        view: { items, steps, tasks, results, turnResult },
        features,
        checks: checkJobs,
        chat: selected,
        turnRuns,
      }),
    [items, steps, tasks, results, turnResult, features, checkJobs, selected, turnRuns],
  );
  const agentCount = useMemo(
    () => agentsOf(rows).filter((row) => row.kind !== "lead").length,
    [rows],
  );
  return { rows, agentCount };
}

type Standing = Pick<ChatPaneView, "feature" | "toStart" | "fresh">;

function standingOf(feed: Feed, selected: string, items: Reading["items"]): Standing {
  const feature = feed.features.findLast((candidate) => candidate.chat === selected) ?? null;
  const known = feed.chats.find((chat) => chat.id === selected);
  const isQuiet = feed.ready && !feed.turns.running.has(selected) && feature === null;
  const toStart = isQuiet && !FEEDS.includes(selected) && unasked(known, items);
  const fresh = toStart && items.length === 0 && known === undefined;
  return { feature, toStart, fresh };
}

export function useChatView(feed: Feed, selected: string): ChatPaneView {
  const { features, msgs, turns, load, refreshSlips } = feed;
  useEffect(() => {
    load(selected);
    void refreshSlips();
  }, [selected, load, refreshSlips]);
  const fids = useStableList(
    useMemo(() => ownedFeatures(features, selected), [features, selected]),
  );
  useEffect(() => fids.forEach(load), [fids, load]);
  const view = useMemo(() => chatView(msgs, features, selected), [msgs, features, selected]);
  const turnRuns = turns.running.has(selected);
  const { rows, agentCount } = useWork(feed, selected, view);
  const todos = useMemo(() => latestTodos(msgs, selected), [msgs, selected]);
  const history = useStableList(useMemo(() => sentLines(msgs, selected), [msgs, selected]));
  const progress = todos && showProgress(todos, turnRuns) ? todos : null;
  const { feature, toStart, fresh } = standingOf(feed, selected, view.items);
  return useMemo(
    () => ({
      ...view,
      fids,
      turnRuns,
      rows,
      agentCount,
      history,
      progress,
      feature,
      toStart,
      fresh,
    }),
    [view, fids, turnRuns, rows, agentCount, history, progress, feature, toStart, fresh],
  );
}
