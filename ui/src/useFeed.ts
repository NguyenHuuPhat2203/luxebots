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
import {
  type BellItem,
  bellNotes,
  type ChannelLines,
  linesOf,
  loadHistory,
  withHistory,
} from "./feed";
import type { JobsByKey } from "./job_rows";
import type { Marks } from "./steer_marks";
import { FEEDS, type ProjectAccess } from "./types";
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
  channels: ChannelLines;
  notes: (ChannelMessage & BellItem)[];
  rate: RateLimit | null;
  access: ProjectAccess | null;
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
  channels: ChannelLines;
  setChannels: (update: (previous: ChannelLines) => ChannelLines) => void;
  loaded: { current: Set<string> };
  listeners: { current: Set<(message: ChannelMessage) => void> };
} & Pick<Feed, "notes" | "subscribe" | "load" | "notify">;

const NO_CHANNELS: ChannelLines = new Map();

function lastLineId(channels: ChannelLines): number {
  let last = 0;
  for (const lines of channels.values())
    for (const line of lines) last = Math.max(last, line.id ?? 0);
  return last;
}

function useTranscript(): Transcript {
  const [channels, setChannels] = useState<ChannelLines>(NO_CHANNELS);
  const latestChannels = useRef(channels);
  latestChannels.current = channels;
  const loaded = useRef(new Set<string>());
  const listeners = useRef(new Set<(message: ChannelMessage) => void>());

  const subscribe = useCallback((listener: (message: ChannelMessage) => void) => {
    listeners.current.add(listener);
    return (): void => void listeners.current.delete(listener);
  }, []);
  const load = useCallback((channel: string): void => {
    void loadHistory(loaded.current, channel, fetch).then((history) => {
      if (history.length === 0) return;
      setChannels((previous) =>
        new Map(previous).set(channel, withHistory(linesOf(previous, channel), history)),
      );
    });
  }, []);
  const notify = useCallback((channel: string, text: string): void => {
    const id = lastLineId(latestChannels.current) + LOCAL_LINE_ID_STEP;
    const local: ChannelMessage = { type: "notify", channel, text, id };
    for (const listener of listeners.current) listener(local);
    setChannels((previous) =>
      new Map(previous).set(channel, [...linesOf(previous, channel), local]),
    );
  }, []);
  useEffect(() => FEEDS.forEach(load), [load]);
  const notes = useStableList(useMemo(() => bellNotes(channels), [channels]));
  return { channels, setChannels, loaded, listeners, notes, subscribe, load, notify };
}

type ServerLists = Omit<
  Feed,
  "channels" | "notes" | "subscribe" | "load" | "notify" | "rate" | "access" | "ready"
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
  const [identity] = useState<ProjectAccess | null>(
    status && { project: status.project, projects: status.projects, user: status.user },
  );
  const sources = useServerLists();
  const { lists, resync, moves, applySlipBatch } = sources;
  const { channels, setChannels, loaded, listeners, notes, subscribe, load, notify } =
    useTranscript();
  const ready = useFirstLoad(sources);
  const { refreshFeatures, refreshChats } = lists;
  useFeedStream({
    listeners,
    refreshChats,
    moves,
    setters: { loaded, setChannels, setRate, applySlipBatch, refreshFeatures, onProject },
    resync,
  });
  return useMemo(
    () => ({ ...lists, access: identity, subscribe, load, notify, channels, notes, rate, ready }),
    [lists, identity, subscribe, load, notify, channels, notes, rate, ready],
  );
}
