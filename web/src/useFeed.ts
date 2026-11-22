import { useCallback, useEffect, useRef, useState } from "react";
import { applyBatch, loadHistory, resets, withHistory } from "./feed";
import type { Me } from "./Sidebar";
import { type Chat, type Connections, FEEDS, type Feature, type Msg, type RateLimit } from "./types";

/** What the server says, kept current: the features, the chats, the chat apps, the quota, who asks (`me`) and the
 *  transcript of every channel the page has seen. The transcript is the server's log of a channel (`load`, once per
 *  channel) with what the SSE stream brings after it. `subscribe` hands out the raw stream for views that need
 *  every event as it came (the office animates tool calls the transcript merges in place). `notify` adds a line
 *  only this page sees (a 409 from the server). */
export function useFeed() {
  const [features, setFeatures] = useState<Feature[]>([]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [rate, setRate] = useState<RateLimit | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [chats, setChats] = useState<Chat[]>([]);
  // The chat apps (personal install only: `null` when the server has none, which hides the button).
  const [conns, setConns] = useState<Connections | null>(null);
  const loaded = useRef(new Set<string>());
  const listeners = useRef(new Set<(m: Msg) => void>());

  const refresh = useCallback(async () => {
    const r = await fetch("/api/features");
    if (r.ok) setFeatures(await r.json());
  }, []);
  const refreshChats = useCallback(async () => {
    const r = await fetch("/api/chats");
    if (r.ok) setChats(await r.json());
  }, []);
  const loadConns = useCallback(async () => {
    try {
      const r = await fetch("/api/connections");
      if (r.ok) setConns(await r.json());
      else if (r.status === 404) setConns(null);
    } catch {} // server down: keep what we have; the next poll or stream message asks again
  }, []);
  const subscribe = useCallback((fn: (m: Msg) => void) => {
    listeners.current.add(fn);
    return () => void listeners.current.delete(fn);
  }, []);
  // History: asked once per channel; deduped by row id against what the stream brought meanwhile.
  const load = useCallback((channel: string) => {
    loadHistory(loaded.current, channel, fetch).then((hist) => {
      if (hist.length) setMsgs((p) => withHistory(p, hist));
    });
  }, []);
  const notify = useCallback((channel: string, text: string) => setMsgs((p) => [...p, { type: "notify", feature_id: channel, text }]), []);

  useEffect(() => {
    fetch("/api/status").then(async (r) => {
      if (!r.ok) return;
      const s = await r.json();
      setRate(s.rate_limit);
      setMe({ repo: s.repo, repos: s.repos, user: s.user });
    });
  }, []);

  useEffect(() => {
    refresh();
    refreshChats();
    loadConns();
    let chatTimer = 0;
    const es = new EventSource("/api/stream"); // auto-reconnects natively
    // Deltas arrive many times per second: coalesce into one state update per frame.
    let pending: Msg[] = [];
    let raf = 0;
    const flush = () => {
      raf = 0;
      const batch = pending;
      pending = [];
      // `project`: the server now shows another repo (picker or an editor turn): start over.
      if (batch.some((m) => m.type === "project")) location.reload();
      // `reset` (/clear, /delete): forget that channel's lines; history reloads on next select.
      for (const id of resets(batch)) loaded.current.delete(id);
      setMsgs((p) => applyBatch(p, batch));
      const rl = batch.findLast((m) => m.type === "trace" && m.kind === "rate_limit");
      if (rl && rl.type === "trace") setRate(rl.input as RateLimit);
      if (batch.some((m) => m.type !== "trace" || m.kind === "result")) refresh();
    };
    es.onmessage = (e) => {
      const raw = JSON.parse(e.data);
      // `connections`: a request or a user changed; it is no line of any transcript
      if (raw.type === "connections") return void loadConns();
      const m: Msg = raw;
      for (const fn of listeners.current) fn(m);
      const mail = m.type === "notify" && FEEDS.includes(m.feature_id);
      if (mail || m.type === "human" || (m.type === "trace" && m.kind === "result")) {
        clearTimeout(chatTimer);
        chatTimer = window.setTimeout(refreshChats, 500);
      }
      pending.push(m);
      if (!raf) raf = requestAnimationFrame(flush);
    };
    return () => {
      es.close();
      cancelAnimationFrame(raf);
      clearTimeout(chatTimer);
    };
  }, [refresh, refreshChats, loadConns]);

  return { features, msgs, rate, me, chats, conns, subscribe, load, notify, loadConns };
}
