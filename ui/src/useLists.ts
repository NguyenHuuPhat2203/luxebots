import { useCallback, useMemo, useRef, useState } from "react";
import type {
  ChannelMessage,
  ChatListing,
  Connections,
  FeatureSummary,
  JobsBody,
  QueueView,
  SlipMessage,
} from "../../src/core/wire.ts";
import { Latest, request } from "./api";
import {
  abortTurn,
  applyQueue,
  applyTurns,
  beginTurn,
  type ChatTurnStates,
  mergeQueues,
  NO_TURNS,
  resyncTurns,
  seedTurns,
} from "./dock";
import { applyJob, type JobsByKey, replaceJobs, seedJobs } from "./job_rows";
import { applySlips, fetchSlips, touchesSlips } from "./slips";
import { markBack, markRead, type Marks, NO_MARKS } from "./steer_marks";
import type { MessageOfType } from "./stream_routes";

const NO_CHAT_APPS_STATUS = 404;
const MS_PER_SECOND = 1000;

export type FeatureList = { features: FeatureSummary[]; refresh: () => Promise<void> };

export function useFeatures(): FeatureList {
  const [features, setFeatures] = useState<FeatureSummary[]>([]);
  const latest = useRef(new Latest());
  const refresh = useCallback(async (): Promise<void> => {
    const isLatest = latest.current.start();
    const reply = await request<FeatureSummary[]>("/api/features");
    if (reply.ok && isLatest()) setFeatures(reply.body);
  }, []);
  return useMemo(() => ({ features, refresh }), [features, refresh]);
}

export type SlipList = {
  slips: SlipMessage[];
  refresh: () => Promise<void>;
  apply: (batch: readonly ChannelMessage[]) => void;
};

export function useSlips(): SlipList {
  const [slips, setSlips] = useState<SlipMessage[]>([]);
  const latest = useRef(new Latest());
  const refresh = useCallback(async (): Promise<void> => {
    const isLatest = latest.current.start();
    const list = await fetchSlips();
    if (list && isLatest()) setSlips(list);
  }, []);
  const apply = useCallback(
    (batch: readonly ChannelMessage[]): void => {
      if (!touchesSlips(batch)) return;
      setSlips((previous) => applySlips(previous, batch));
      void refresh();
    },
    [refresh],
  );
  return useMemo(() => ({ slips, refresh, apply }), [slips, refresh, apply]);
}

export type JobList = {
  jobs: JobsByKey[string][];
  seed: () => Promise<void>;
  resync: () => Promise<void>;
  apply: (message: MessageOfType<"job">) => void;
};

export function useJobs(): JobList {
  const [checks, setChecks] = useState<JobsByKey>({});
  const load = useCallback(
    async (merge: (previous: JobsByKey, list: JobsBody["jobs"]) => JobsByKey): Promise<void> => {
      const reply = await request<JobsBody>("/api/jobs");
      if (reply.ok) setChecks((previous) => merge(previous, reply.body.jobs));
    },
    [],
  );
  const seedList = useCallback(() => load(seedJobs), [load]);
  const resyncList = useCallback(() => load((_, list) => replaceJobs(list)), [load]);
  const apply = useCallback(
    (message: MessageOfType<"job">): void =>
      setChecks((previous) => applyJob(previous, message, Date.now() / MS_PER_SECOND)),
    [],
  );
  const jobs = useMemo(() => Object.values(checks), [checks]);
  return useMemo(
    () => ({ jobs, seed: seedList, resync: resyncList, apply }),
    [jobs, seedList, resyncList, apply],
  );
}

export type QueueViewList = {
  queues: Record<string, QueueView>;
  refresh: () => Promise<void>;
  apply: (message: MessageOfType<"queue">) => void;
};

export function useQueueViews(): QueueViewList {
  const [queues, setQueues] = useState<Record<string, QueueView>>({});
  const latest = useRef(new Latest());
  const clock = useRef(0);
  const messageClockByChat = useRef(new Map<string, number>());
  const refresh = useCallback(async (): Promise<void> => {
    const isLatest = latest.current.start();
    const askedAt = ++clock.current;
    const reply = await request<Record<string, QueueView>>("/api/queues");
    if (!reply.ok || !isLatest()) return;
    const spokenSince = [...messageClockByChat.current].filter(([, heardAt]) => heardAt > askedAt);
    const newer = new Set(spokenSince.map(([chat]) => chat));
    setQueues((previous) => mergeQueues(reply.body, previous, newer));
  }, []);
  const apply = useCallback((message: MessageOfType<"queue">): void => {
    messageClockByChat.current.set(message.channel, ++clock.current);
    setQueues((previous) => applyQueue(previous, message));
  }, []);
  return useMemo(() => ({ queues, refresh, apply }), [queues, refresh, apply]);
}

export type TurnsUpdate = (turns: ChatTurnStates) => ChatTurnStates;

export type TurnList = {
  turns: ChatTurnStates;
  update: (change: TurnsUpdate) => void;
  start: (chat: string) => boolean;
  abortStart: (chat: string) => void;
  apply: (message: MessageOfType<"turn">) => void;
};

export function useTurns(): TurnList {
  const latestTurns = useRef<ChatTurnStates>(NO_TURNS);
  const [turns, setTurns] = useState<ChatTurnStates>(NO_TURNS);
  const update = useCallback((change: TurnsUpdate): void => {
    latestTurns.current = change(latestTurns.current);
    setTurns(latestTurns.current);
  }, []);
  const start = useCallback(
    (chat: string): boolean => {
      if (latestTurns.current.running.has(chat)) return false;
      update((previous) => beginTurn(previous, chat));
      return true;
    },
    [update],
  );
  const abortStart = useCallback(
    (chat: string): void => update((previous) => abortTurn(previous, chat)),
    [update],
  );
  const apply = useCallback(
    (message: MessageOfType<"turn">): void => update((previous) => applyTurns(previous, [message])),
    [update],
  );
  return useMemo(
    () => ({ turns, update, start, abortStart, apply }),
    [turns, update, start, abortStart, apply],
  );
}

export type ChatList = {
  chats: ChatListing[];
  refresh: () => Promise<void>;
  resync: () => Promise<void>;
};

export function useChats(update: (change: TurnsUpdate) => void): ChatList {
  const [chats, setChats] = useState<ChatListing[]>([]);
  const load = useCallback(
    async (
      merge: (turns: ChatTurnStates, list: readonly ChatListing[]) => ChatTurnStates,
    ): Promise<void> => {
      const reply = await request<ChatListing[]>("/api/chats");
      if (!reply.ok) return;
      setChats(reply.body);
      update((turns) => merge(turns, reply.body));
    },
    [update],
  );
  const refresh = useCallback(() => load(seedTurns), [load]);
  const resyncList = useCallback(() => load(resyncTurns), [load]);
  return useMemo(() => ({ chats, refresh, resync: resyncList }), [chats, refresh, resyncList]);
}

export type ConnectionList = { connections: Connections | null; load: () => Promise<void> };

export function useConnections(): ConnectionList {
  const [connections, setConns] = useState<Connections | null>(null);
  const load = useCallback(async (): Promise<void> => {
    const reply = await request<Connections>("/api/connections");
    if (reply.ok) setConns(reply.body);
    else if (reply.status === NO_CHAT_APPS_STATUS) setConns(null);
  }, []);
  return useMemo(() => ({ connections, load }), [connections, load]);
}

export type SteerMarks = {
  marks: Marks;
  back: (ids: readonly string[]) => void;
  read: (id: string) => void;
};

export function useMarks(): SteerMarks {
  const [marks, setMarks] = useState<Marks>(NO_MARKS);
  const back = useCallback(
    (ids: readonly string[]) => setMarks((previous) => markBack(previous, ids)),
    [],
  );
  const read = useCallback((id: string) => setMarks((previous) => markRead(previous, id)), []);
  return useMemo(() => ({ marks, back, read }), [marks, back, read]);
}
