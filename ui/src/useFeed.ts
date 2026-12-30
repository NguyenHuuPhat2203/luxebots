import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ChannelMessage,
  ChatListing,
  Connections,
  FeatureSummary,
  QueueView,
  RateLimit,
  SlipMessage,
  StatusBody,
} from "../../src/core/wire.ts";
import type { ChatTurnStates } from "./dock";
import { type BellItem, isBellItem, loadHistory, withHistory } from "./feed";
import type { JobsByKey } from "./job_rows";
import type { Marks } from "./steer_marks";
import { FEEDS, type Me } from "./types";
import { type ListResync, type StreamWiring, useFeedStream } from "./useFeedStream";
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
import { useStableList } from "./useStableList";

const LOCAL_LINE_ID_STEP = 1e-6;

export type Feed = {
  features: FeatureSummary[];
  messages: ChannelMessage[];
  notes: (ChannelMessage & BellItem)[];
  rate: RateLimit | null;
  me: Me | null;
  chats: ChatListing[];
  connections: Connections | null;
  checkJobs: JobsByKey[string][];
  queues: Record<string, QueueView>;
  turns: ChatTurnStates;
  startTurn: (chat: string) => boolean;
  abortTurn: (chat: string) => void;
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
  load: (channel: string) => void;
  notify: (channel: string, text: string) => void;
  loadConns: () => Promise<void>;
  slips: SlipMessage[];
  ready: boolean;
  refreshSlips: () => Promise<void>;
  refreshFeatures: () => Promise<void>;
  refreshChats: () => Promise<void>;
  marks: Marks;
  markBack: (ids: readonly string[]) => void;
};

type Transcript = {
  messages: ChannelMessage[];
  setMsgs: (update: (previous: ChannelMessage[]) => ChannelMessage[]) => void;
  loaded: { current: Set<string> };
  listeners: { current: Set<(message: ChannelMessage) => void> };
} & Pick<Feed, "notes" | "subscribe" | "load" | "notify">;

function useTranscript(): Transcript {
  const [messages, setMsgs] = useState<ChannelMessage[]>([]);
  const latestMessages = useRef(messages);
  latestMessages.current = messages;
  const loaded = useRef(new Set<string>());
  const listeners = useRef(new Set<(message: ChannelMessage) => void>());

  const subscribe = useCallback((listener: (message: ChannelMessage) => void) => {
    listeners.current.add(listener);
    return (): void => void listeners.current.delete(listener);
  }, []);
  const load = useCallback((channel: string): void => {
    void loadHistory(loaded.current, channel, fetch).then((history) => {
      if (history.length) setMsgs((previous) => withHistory(previous, history));
    });
  }, []);
  const notify = useCallback((channel: string, text: string): void => {
    const lastId = latestMessages.current.reduce((last, line) => Math.max(last, line.id ?? 0), 0);
    const local: ChannelMessage = {
      type: "notify",
      channel,
      text,
      id: lastId + LOCAL_LINE_ID_STEP,
    };
    for (const listener of listeners.current) listener(local);
    setMsgs((previous) => [...previous, local]);
  }, []);
  useEffect(() => FEEDS.forEach(load), [load]);
  const notes = useStableList(
    useMemo(
      () => messages.filter(isBellItem).sort((first, second) => first.at - second.at),
      [messages],
    ),
  );
  return { messages, setMsgs, loaded, listeners, notes, subscribe, load, notify };
}

type ServerLists = Omit<
  Feed,
  "messages" | "notes" | "subscribe" | "load" | "notify" | "rate" | "me" | "ready"
>;

type ListSources = {
  lists: ServerLists;
  resync: ListResync;
  moves: StreamWiring["moves"];
  applySlipBatch: (batch: readonly ChannelMessage[]) => void;
  seedJobs: () => Promise<void>;
};

function useServerLists(): ListSources {
  const { features, refresh: refreshFeatures } = useFeatures();
  const { slips, refresh: refreshSlips, apply: applySlipBatch } = useSlips();
  const { jobs: checkJobs, seed: seedJobs, resync: resyncJobs, apply: applyJob } = useJobs();
  const { queues, refresh: refreshQueues, apply: applyQueue } = useQueueViews();
  const { turns, update, start: startTurn, abortStart: abortTurn, apply: applyTurn } = useTurns();
  const { chats, refresh: refreshChats, resync: resyncChats } = useChats(update);
  const { connections, load: loadConns } = useConnections();
  const { marks, back: markBack, read: markRead } = useMarks();
  const actions = useMemo(
    () => ({
      startTurn,
      abortTurn,
      loadConns,
      refreshSlips,
      refreshFeatures,
      refreshChats,
      markBack,
    }),
    [startTurn, abortTurn, loadConns, refreshSlips, refreshFeatures, refreshChats, markBack],
  );
  const lists = useMemo(
    () => ({ ...actions, features, chats, connections, checkJobs, queues, turns, slips, marks }),
    [actions, features, chats, connections, checkJobs, queues, turns, slips, marks],
  );
  const resync = { resyncJobs, refreshSlips, refreshQueues, resyncChats };
  const moves = { loadConns, applyJob, applyQueue, applyTurn, markRead };
  return { lists, resync, moves, applySlipBatch, seedJobs };
}

function useFirstLoad({ lists, resync, seedJobs }: ListSources): boolean {
  const [ready, setReady] = useState(false);
  const { refreshFeatures, refreshSlips, loadConns, refreshChats } = lists;
  const { refreshQueues } = resync;
  useEffect(() => {
    void Promise.all([refreshFeatures(), refreshSlips(), loadConns(), refreshChats()]).then(() =>
      setReady(true),
    );
    void seedJobs();
    void refreshQueues();
  }, [refreshFeatures, refreshSlips, loadConns, refreshChats, seedJobs, refreshQueues]);
  return ready;
}

export function useFeed(status: StatusBody | null, onProject: (project: string) => void): Feed {
  const [rate, setRate] = useState<RateLimit | null>(status?.rateLimit ?? null);
  const [identity] = useState<Me | null>(
    status && { project: status.project, projects: status.projects, user: status.user },
  );
  const sources = useServerLists();
  const { lists, resync, moves, applySlipBatch } = sources;
  const { messages, setMsgs, loaded, listeners, notes, subscribe, load, notify } = useTranscript();
  const ready = useFirstLoad(sources);
  const { refreshFeatures, refreshChats } = lists;
  useFeedStream({
    listeners,
    refreshChats,
    moves,
    setters: { loaded, setMsgs, setRate, applySlipBatch, refreshFeatures, onProject },
    resync,
  });
  return useMemo(
    () => ({ ...lists, me: identity, subscribe, load, notify, messages, notes, rate, ready }),
    [lists, identity, subscribe, load, notify, messages, notes, rate, ready],
  );
}
