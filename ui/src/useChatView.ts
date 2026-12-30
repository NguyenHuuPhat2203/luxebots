import { useEffect, useMemo } from "react";
import { unasked } from "./chat_list";
import { latestTodos, sentLines, showProgress } from "./dock";
import { chatView, ownedFeatures } from "./feed";
import type { Feed } from "./useFeed";
import { agentsOf, jobRows } from "./job_rows";
import { FEEDS } from "./types";

/** What the open chat shows, made from the feed: its transcript as `chatView` reads it, what runs now (`rows`), the
 *  agent's checklist (`progress`: null when the panel is not shown) and the lines sent (Up and Down in the composer).
 *  It also loads the chat's history, asks the slips again when the chat changes (the stream may have missed one), and
 *  loads the features the chat owns once: their agent traces become cards among the chat lines. */
export function useChatView(feed: Feed, selected: string) {
  const { features, msgs, turns, checkJobs, chats, ready, load, refreshSlips } = feed;
  useEffect(() => load(selected), [selected, load]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the effect runs when the chat changes, whatever it reads
  useEffect(() => void refreshSlips(), [selected, refreshSlips]);
  const fids = useMemo(() => ownedFeatures(features, selected), [features, selected]);
  useEffect(() => fids.forEach(load), [fids, load]);
  const view = useMemo(() => chatView(msgs, features, selected), [msgs, features, selected]);
  const turnRuns = turns.running.has(selected);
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
  const agentCount = useMemo(() => agentsOf(rows).filter((r) => r.kind !== "lead").length, [rows]);
  const todos = useMemo(() => latestTodos(msgs, selected), [msgs, selected]);
  const history = useMemo(() => sentLines(msgs, selected), [msgs, selected]);
  const progress = todos && showProgress(todos, turnRuns) ? todos : null;
  /** the chat's latest feature: the head says how far it is */
  const feature = features.findLast((f) => f.chat === selected) ?? null;
  const known = chats.find((c) => c.id === selected);
  /** its first message is still to come: it carries who works on it and where */
  const toStart =
    ready && !turnRuns && feature === null && !FEEDS.includes(selected) && unasked(known, items);
  // nothing said in it and none of the server's lists knows it: a new task
  const fresh = toStart && items.length === 0 && known === undefined;
  return { ...view, fids, turnRuns, rows, agentCount, history, progress, feature, toStart, fresh };
}

export type ChatPaneView = ReturnType<typeof useChatView>;
