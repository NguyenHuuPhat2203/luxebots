// What the server lists, each kept current by its own hook: asked at the start, asked again when the stream may have
// missed something, and moved by the stream's own messages meanwhile. `useFeed` wires them to the stream.
import { useCallback, useMemo, useRef, useState } from "react";
import type {
  ChannelMessage,
  Chat,
  Connections,
  FeatureSummary,
  JobsBody,
  QueueView,
  SlipMessage,
} from "../../src/core/wire.ts";
import { request, Latest } from "./api";
import {
  abort,
  applyQueue,
  applyTurns,
  begin,
  mergeQueues,
  NO_TURNS,
  resync,
  seed,
  type ChatTurnStates,
} from "./dock";
import { applyJob, type JobsByKey, replaceJobs, seedJobs } from "./job_rows";
import { applySlips, fetchSlips, touchesSlips } from "./slips";
import { markBack, markRead, type Marks, NO_MARKS } from "./steer_marks";

/** GET /api/features. */
export function useFeatures() {
  const [features, setFeatures] = useState<FeatureSummary[]>([]);
  const refresh = useCallback(async () => {
    const r = await request<FeatureSummary[]>("/api/features");
    if (r.ok) setFeatures(r.body);
  }, []);
  return { features, refresh };
}

/** The slips waiting for the human: the server's list, asked at the start, after the stream came back and whenever a
 *  message may have changed it; the stream's `ask` and `decision` move it meanwhile. An older answer never replaces a newer. */
export function useSlips() {
  const [slips, setSlips] = useState<SlipMessage[]>([]);
  const latest = useRef(new Latest());
  const refresh = useCallback(async () => {
    const live = latest.current.start();
    const list = await fetchSlips();
    if (list && live()) setSlips(list);
  }, []);
  /** A batch of live messages: the slips it moves move at once, and the server's list is asked for what it cannot see. */
  const apply = useCallback(
    (batch: readonly ChannelMessage[]) => {
      if (!touchesSlips(batch)) return;
      setSlips((p) => applySlips(p, batch));
      void refresh();
    },
    [refresh],
  );
  return { slips, refresh, apply };
}

/** The harness's own jobs (its checks): the latest `job` message of each. `seed` at load, `resync` after the stream
 *  came back, when what it said meanwhile is lost. A server without the route has none. */
export function useJobs() {
  const [checks, setChecks] = useState<JobsByKey>({});
  const asked = useCallback(
    async (into: (prev: JobsByKey, list: JobsBody["jobs"]) => JobsByKey) => {
      const r = await request<JobsBody>("/api/jobs");
      if (r.ok) setChecks((p) => into(p, r.body.jobs));
    },
    [],
  );
  const seedJobList = useCallback(() => asked(seedJobs), [asked]);
  const resyncJobList = useCallback(() => asked((_, list) => replaceJobs(list)), [asked]);
  const apply = useCallback(
    (m: Extract<ChannelMessage, { type: "job" }>) =>
      setChecks((p) => applyJob(p, m, Date.now() / 1000)),
    [],
  );
  const jobs = useMemo(() => Object.values(checks), [checks]);
  return { jobs, seed: seedJobList, resync: resyncJobList, apply };
}

/** The follow-up queues, one per chat that has cards: the server's list at the start and after a reconnect, the
 *  stream's `queue` messages meanwhile. An answer applies only if no newer request started, and it never replaces a chat
 *  a `queue` message spoke of after the request. */
export function useQueueViews() {
  const [queues, setQueues] = useState<Record<string, QueueView>>({});
  const latest = useRef(new Latest());
  const clock = useRef(0);
  const at = useRef(new Map<string, number>()); // chat → the clock of its last `queue` message
  const refresh = useCallback(async () => {
    const live = latest.current.start();
    const since = ++clock.current;
    const r = await request<Record<string, QueueView>>("/api/queues");
    if (!r.ok || !live()) return;
    const newer = new Set([...at.current].filter(([, when]) => when > since).map(([chat]) => chat));
    setQueues((p) => mergeQueues(r.body, p, newer));
  }, []);
  const apply = useCallback((m: Extract<ChannelMessage, { type: "queue" }>) => {
    at.current.set(m.channel, ++clock.current);
    setQueues((p) => applyQueue(p, m));
  }, []);
  return { queues, refresh, apply };
}

/** Which chats run a turn and how each one's last turn ended: the stream's `turn` messages, no line of any transcript. */
export function useTurns() {
  const ref = useRef<ChatTurnStates>(NO_TURNS);
  const [turns, setState] = useState<ChatTurnStates>(NO_TURNS);
  const change = useCallback((fn: (t: ChatTurnStates) => ChatTurnStates) => {
    ref.current = fn(ref.current);
    setState(ref.current);
  }, []);
  /** `chat` runs from now on, before the server says so; false when it ran already. */
  const start = useCallback(
    (chat: string) => {
      if (ref.current.running.has(chat)) return false;
      change((t) => begin(t, chat));
      return true;
    },
    [change],
  );
  const abortStart = useCallback((chat: string) => change((t) => abort(t, chat)), [change]);
  const apply = useCallback(
    (m: Extract<ChannelMessage, { type: "turn" }>) => change((t) => applyTurns(t, [m])),
    [change],
  );
  return { turns, change, start, abortStart, apply };
}

/** GET /api/chats: the chats, and with them which ones run. `refresh` is for the chats the stream has not spoken of
 *  (at load, when a chat's cost moved); `resync` is after the stream reconnected, when the server's list is the truth. */
export function useChats(change: (fn: (t: ChatTurnStates) => ChatTurnStates) => void) {
  const [chats, setChats] = useState<Chat[]>([]);
  const asked = useCallback(
    async (merge: (t: ChatTurnStates, list: readonly Chat[]) => ChatTurnStates) => {
      const r = await request<Chat[]>("/api/chats");
      if (!r.ok) return;
      setChats(r.body);
      change((t) => merge(t, r.body));
    },
    [change],
  );
  const refresh = useCallback(() => asked(seed), [asked]);
  const resyncChats = useCallback(() => asked(resync), [asked]);
  return { chats, refresh, resync: resyncChats };
}

/** The chat apps (personal install only: `null` when the server has none, which hides the button). */
export function useConnections() {
  const [conns, setConns] = useState<Connections | null>(null);
  const load = useCallback(async () => {
    const r = await request<Connections>("/api/connections");
    if (r.ok) setConns(r.body);
    else if (r.status === 404) setConns(null); // any other failure (the server down): keep what we have; the next poll or stream message asks again
  }, []);
  return { conns, load };
}

/** Which steers the developer read (the stream's `delivered`) and which came back to the composer. ponytail: kept for
 *  the life of the page, an id each; a long session may hold thousands, trim if one ever weighs. */
export function useMarks() {
  const [marks, setMarks] = useState<Marks>(NO_MARKS);
  const back = useCallback((ids: readonly string[]) => setMarks((p) => markBack(p, ids)), []);
  const read = useCallback((id: string) => setMarks((p) => markRead(p, id)), []);
  return { marks, back, read };
}
