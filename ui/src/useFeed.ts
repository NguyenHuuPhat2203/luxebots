import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChannelMessage, RateLimit, StatusBody } from "../../src/core/wire.ts";
import { useFeedStream } from "./feedStream";
import { isBellItem, loadHistory, withHistory } from "./feed";
import { FEEDS, type Me } from "./types";
import {
  useChats,
  useConnections,
  useFeatures,
  useJobs,
  useMarks,
  useQueueViews,
  useSlips,
  useTurns,
} from "./useLists";

/** What the server says, kept current: the features, the chats, the chat apps, the quota, who asks (`me`) and the
 *  transcript of every channel the page has seen. The transcript is the server's log of a channel (`load`, once per
 *  channel) with what the SSE stream brings after it; the feed chats (inbox, routines) load at the start, for the
 *  bell's `notes` (their dated lines, oldest first). `subscribe` hands out the raw stream for views that need
 *  every event as it came (the office animates tool calls the transcript merges in place, the chat's live region speaks
 *  them); history never goes through it. `notify` adds a line only this page sees (a 409 from the server) and tells the
 *  same listeners. `turns` is which chats run a turn and how each one's last turn ended (the stream's `turn` messages,
 *  no lines of any transcript; `GET /api/chats` for the chats it has not spoken of, and again after the stream
 *  reconnects); `begin` says a chat starts a turn before the server does, `abort` takes it back when the send failed.
 *  `checkJobs` are the harness's own jobs (its checks), the latest `job` message of each (no line of any transcript;
 *  `GET /api/jobs` at the start, and again after the stream reconnects). `queues` are the server's follow-up queues, one
 *  per chat that has cards (the stream's `queue` messages, no line of any transcript; `GET /api/queues` at the start and
 *  again after the stream reconnects). `onProject` (stable): the server shows another project now, which this feed is not of. */
export function useFeed(status: StatusBody | null, onProject: () => void) {
  const [msgs, setMsgs] = useState<ChannelMessage[]>([]);
  const [rate, setRate] = useState<RateLimit | null>(status?.rateLimit ?? null);
  const [me] = useState<Me | null>(
    status && { repo: status.repo, repos: status.repos, user: status.user },
  );
  const [ready, setReady] = useState(false); // the first lists of features, slips and chats have come back
  const { features, refresh: refreshFeatures } = useFeatures();
  const { slips, refresh: refreshSlips, apply: applySlipBatch } = useSlips();
  const jobs = useJobs();
  const queueViews = useQueueViews();
  const {
    turns,
    change: changeTurns,
    start: startTurn,
    abortStart: abortTurn,
    apply: applyTurn,
  } = useTurns();
  const chatList = useChats(changeTurns);
  const { conns, load: loadConns } = useConnections();
  const { marks, back: markBack, read: markRead } = useMarks();
  const latest = useRef(msgs);
  latest.current = msgs;
  const loaded = useRef(new Set<string>());
  const listeners = useRef(new Set<(m: ChannelMessage) => void>());

  const subscribe = useCallback((fn: (m: ChannelMessage) => void) => {
    listeners.current.add(fn);
    return () => void listeners.current.delete(fn);
  }, []);
  // History: asked once per channel; deduped by row id against what the stream brought meanwhile.
  const load = useCallback((channel: string) => {
    loadHistory(loaded.current, channel, fetch).then((hist) => {
      if (hist.length) setMsgs((p) => withHistory(p, hist));
    });
  }, []);
  const notify = useCallback((channel: string, text: string) => {
    // no row of the log: a place of its own after the last line the page has
    const last = latest.current.reduce((n, x) => Math.max(n, x.id ?? 0), 0);
    const m: ChannelMessage = { type: "notify", channel, text, id: last + 1e-6 };
    for (const fn of listeners.current) fn(m);
    setMsgs((p) => [...p, m]);
  }, []);
  useEffect(() => FEEDS.forEach(load), [load]);
  const notes = useMemo(() => msgs.filter(isBellItem).sort((a, b) => a.at - b.at), [msgs]);

  const { seed: seedJobs, resync: resyncJobs, apply: applyJob } = jobs;
  const { refresh: refreshQueues, apply: applyQueue } = queueViews;
  const { refresh: refreshChats, resync: resyncChats } = chatList;
  useEffect(() => {
    Promise.all([refreshFeatures(), refreshSlips(), loadConns(), refreshChats()]).then(() =>
      setReady(true),
    );
    void seedJobs();
    void refreshQueues();
  }, [refreshFeatures, refreshSlips, loadConns, refreshChats, seedJobs, refreshQueues]);
  useFeedStream({
    listeners,
    refreshChats,
    loadConns,
    applyJob,
    applyQueue,
    applyTurn,
    markRead,
    loaded,
    setMsgs,
    setRate,
    applySlipBatch,
    refreshFeatures,
    onProject,
    resyncJobs,
    refreshSlips,
    refreshQueues,
    resyncChats,
  });

  return {
    features,
    msgs,
    notes,
    rate,
    me,
    chats: chatList.chats,
    conns,
    checkJobs: jobs.jobs,
    queues: queueViews.queues,
    turns,
    startTurn,
    abortTurn,
    subscribe,
    load,
    notify,
    loadConns,
    slips,
    ready,
    refreshSlips,
    refreshFeatures,
    refreshChats,
    marks,
    markBack,
  };
}

export type Feed = ReturnType<typeof useFeed>;
