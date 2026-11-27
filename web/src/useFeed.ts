import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyBatch, isNote, loadHistory, resets, withHistory } from "./feed";
import {
  abort,
  applyQueue,
  applyTurns,
  begin,
  mergeQueues,
  NO_TURNS,
  resync,
  seed,
  type Turns,
} from "./dock";
import { applyJob, type Checks, seedJobs } from "./jobrows";
import { call } from "./api";
import { applySlips, fetchSlips, touchesSlips } from "./slips";
import type {
  ChannelMsg,
  Chat,
  Connections,
  FeatureSummary,
  JobsBody,
  QueueView,
  RateLimit,
  SlipMsg,
  StatusBody,
} from "../../src/core/wire.ts";
import { markBack as withBack, markRead, type Marks, NO_MARKS, unsteered } from "./steer";
import { FEEDS, type Me } from "./types";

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
 *  again after the stream reconnects). */
export function useFeed(status: StatusBody | null) {
  const [features, setFeatures] = useState<FeatureSummary[]>([]);
  const [msgs, setMsgs] = useState<ChannelMsg[]>([]);
  const [rate, setRate] = useState<RateLimit | null>(status?.rate_limit ?? null);
  const [me] = useState<Me | null>(
    status && { repo: status.repo, repos: status.repos, user: status.user },
  );
  const [chats, setChats] = useState<Chat[]>([]);
  const [slips, setSlips] = useState<SlipMsg[]>([]);
  const [ready, setReady] = useState(false); // the first lists of features and slips have come back
  const listing = useRef(0); // the number of the newest request for the list
  // Which steers the developer read (the stream's `delivered`) and which came back to the composer. ponytail: kept for the
  // life of the page, an id each; a long session may hold thousands, trim if one ever weighs.
  const [marks, setMarks] = useState<Marks>(NO_MARKS);
  const markBack = useCallback((ids: readonly string[]) => setMarks((p) => withBack(p, ids)), []);
  const [checks, setChecks] = useState<Checks>({});
  const [queues, setQueues] = useState<Record<string, QueueView>>({});
  const turnsRef = useRef<Turns>(NO_TURNS);
  const [turns, setTurnsState] = useState<Turns>(NO_TURNS);
  const setTurns = useCallback((fn: (t: Turns) => Turns) => {
    turnsRef.current = fn(turnsRef.current);
    setTurnsState(turnsRef.current);
  }, []);
  // The chat apps (personal install only: `null` when the server has none, which hides the button).
  const [conns, setConns] = useState<Connections | null>(null);
  const loaded = useRef(new Set<string>());
  const listeners = useRef(new Set<(m: ChannelMsg) => void>());

  const refresh = useCallback(async () => {
    const r = await call<FeatureSummary[]>("/api/features");
    if (r.ok) setFeatures(r.body);
  }, []);
  // The slips waiting for the human: the server's list, asked at the start, after the stream came back and whenever a
  // message may have changed it; the stream's `ask` and `decision` move it meanwhile. An older answer never replaces a newer.
  const refreshSlips = useCallback(async () => {
    const n = ++listing.current;
    const list = await fetchSlips();
    if (list && n === listing.current) setSlips(list);
  }, []);
  const refreshChats = useCallback(async () => {
    const r = await call<Chat[]>("/api/chats");
    if (!r.ok) return;
    setChats(r.body);
    setTurns((t) => seed(t, r.body));
  }, [setTurns]);
  // The harness's own jobs (its checks): `replace` after the stream came back, when what it said meanwhile is lost. A
  // server without the route has none.
  const refreshJobs = useCallback(async (replace: boolean) => {
    const r = await call<JobsBody>("/api/jobs");
    if (r.ok) setChecks((p) => seedJobs(p, r.body.jobs, replace));
  }, []);
  // The follow-up queues: the server's list at the start and after a reconnect, the stream's `queue` messages meanwhile.
  // An answer applies only if no newer request started, and it never replaces a chat a later `queue` message spoke of.
  const queueSeq = useRef(0);
  const queueAsked = useRef(0); // the number of the newest request
  const queueAt = useRef(new Map<string, number>()); // chat → the number of its last `queue` message
  const refreshQueues = useCallback(async () => {
    const n = ++queueSeq.current;
    queueAsked.current = n;
    const r = await call<Record<string, QueueView>>("/api/queues");
    if (!r.ok || n !== queueAsked.current) return;
    const newer = new Set([...queueAt.current].filter(([, at]) => at > n).map(([chat]) => chat));
    setQueues((p) => mergeQueues(r.body, p, newer));
  }, []);
  const loadConns = useCallback(async () => {
    const r = await call<Connections>("/api/connections");
    if (r.ok) setConns(r.body);
    else if (r.status === 404) setConns(null); // any other failure (the server down): keep what we have; the next poll or stream message asks again
  }, []);
  const subscribe = useCallback((fn: (m: ChannelMsg) => void) => {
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
    const m: ChannelMsg = { type: "notify", channel, text };
    for (const fn of listeners.current) fn(m);
    setMsgs((p) => [...p, m]);
  }, []);
  const startTurn = useCallback(
    (chat: string) => {
      if (turnsRef.current.running.has(chat)) return false;
      setTurns((t) => begin(t, chat));
      return true;
    },
    [setTurns],
  );
  const abortTurn = useCallback((chat: string) => setTurns((t) => abort(t, chat)), [setTurns]);
  useEffect(() => FEEDS.forEach(load), [load]);
  const notes = useMemo(() => msgs.filter(isNote).sort((a, b) => a.at - b.at), [msgs]);
  const checkJobs = useMemo(() => Object.values(checks), [checks]);

  useEffect(() => {
    Promise.all([refresh(), refreshSlips(), loadConns()]).then(() => setReady(true));
    refreshChats();
    refreshJobs(false);
    refreshQueues();
    let chatTimer = 0;
    const es = new EventSource("/api/stream"); // auto-reconnects natively
    // What the stream said while it was down is lost: after a reconnect the server's list says which chats run.
    let opened = false;
    es.onopen = async () => {
      if (!opened) {
        opened = true;
        return;
      }
      refreshJobs(true);
      refreshSlips();
      refreshQueues();
      const r = await call<Chat[]>("/api/chats");
      if (!r.ok) return;
      setChats(r.body);
      setTurns((t) => resync(t, r.body));
    };
    // Deltas arrive many times per second: coalesce into one state update per frame.
    let pending: ChannelMsg[] = [];
    let raf = 0;
    let timer = 0;
    const flush = () => {
      raf = 0;
      timer = 0;
      const batch = pending;
      pending = [];
      // `project`: the server now shows another repo (picker or an editor turn): start over.
      if (batch.some((m) => m.type === "project")) location.reload();
      // `reset` (/clear, /delete): forget that channel's lines; history reloads on next select.
      for (const id of resets(batch)) loaded.current.delete(id);
      setMsgs((p) => applyBatch(p, batch));
      if (touchesSlips(batch)) {
        setSlips((p) => applySlips(p, batch));
        refreshSlips();
      }
      const rl = batch.findLast(
        (m): m is Extract<ChannelMsg, { kind: "rate_limit" }> =>
          m.type === "trace" && m.kind === "rate_limit",
      );
      if (rl) setRate(rl.input);
      if (batch.some((m) => m.type !== "trace" || m.kind === "result")) refresh();
    };
    es.onmessage = (e) => {
      const m = JSON.parse(e.data) as ChannelMsg; // the stream sends nothing else
      // `connections`: a request or a user changed; it is no line of any transcript
      if (m.type === "connections") return void loadConns();
      // `job`: a check's progress; it is no line of any transcript, the jobs panel reads it
      if (m.type === "job") return void setChecks((p) => applyJob(p, m, Date.now() / 1000));
      // `queue`: a chat's follow-ups changed; it is no line of any transcript, the dock reads it
      if (m.type === "queue") {
        queueAt.current.set(m.channel, ++queueSeq.current);
        return void setQueues((p) => applyQueue(p, m));
      }
      // `delivered`: the developer read a steer; it is no line of any transcript, the card and the line's note read it
      if (m.type === "delivered") return void setMarks((p) => markRead(p, m.client));
      // A human line the server did not tell to the developer became a turn of its own: no `delivered` follows, so its
      // steer card (if this page sent it) is done now. The line itself goes on into the transcript.
      const alone = unsteered(m);
      if (alone) setMarks((p) => markRead(p, alone));
      // `turn`: which chats run; it is no line of any transcript, but the office hears it (a Stop sends no tool_result)
      if (m.type === "turn") {
        setTurns((t) => applyTurns(t, [m]));
        for (const fn of listeners.current) fn(m);
        if (!m.running) {
          clearTimeout(chatTimer);
          chatTimer = window.setTimeout(refreshChats, 500); // the chat's cost moved
        }
        return;
      }
      for (const fn of listeners.current) fn(m);
      const mail = m.type === "notify" && FEEDS.includes(m.channel);
      if (mail || m.type === "human" || (m.type === "trace" && m.kind === "result")) {
        clearTimeout(chatTimer);
        chatTimer = window.setTimeout(refreshChats, 500);
      }
      pending.push(m);
      schedule();
    };
    // A hidden tab pauses animation frames, so its messages would wait until it is shown; a timer runs on (a slip that
    // arrives meanwhile must reach the bell while nobody looks). The two ids are kept apart for the cleanup.
    const schedule = () => {
      if (raf || timer) return;
      if (document.hidden) timer = window.setTimeout(flush, 0);
      else raf = requestAnimationFrame(flush);
    };
    const hide = () => {
      if (!document.hidden || !raf) return;
      cancelAnimationFrame(raf); // scheduled while shown, and the tab went away before the frame
      raf = 0;
      schedule();
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      es.close();
      document.removeEventListener("visibilitychange", hide);
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      clearTimeout(chatTimer);
    };
  }, [refresh, refreshChats, refreshJobs, refreshSlips, refreshQueues, loadConns, setTurns]);

  return {
    features,
    msgs,
    notes,
    rate,
    me,
    chats,
    conns,
    checkJobs,
    queues,
    turns,
    startTurn,
    abortTurn,
    subscribe,
    load,
    notify,
    loadConns,
    slips,
    ready,
    refreshSlips: refreshSlips,
    refreshFeatures: refresh,
    marks,
    markBack,
  };
}
