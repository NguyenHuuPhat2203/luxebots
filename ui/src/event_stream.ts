// The browser's side of GET /api/stream: the connection, and the coalescing of its messages into one update per frame.
import type { ChannelMessage } from "../../src/core/wire.ts";

/** Opens the stream (the browser reconnects it by itself). `onMessage` hears each message as it came; `onReopen` fires when
 *  the stream came back after a drop: what it said meanwhile is lost, so the caller asks the server's lists again. Returns
 *  the close. */
export function openStream(p: {
  onMessage: (m: ChannelMessage) => void;
  onReopen: () => void;
}): () => void {
  const es = new EventSource("/api/stream");
  let opened = false;
  es.onopen = () => {
    if (opened) p.onReopen();
    opened = true;
  };
  es.onmessage = (e) => p.onMessage(JSON.parse(e.data) as ChannelMessage); // the stream sends nothing else
  return () => es.close();
}

/** Deltas arrive many times per second: `push` gathers messages and `flush` gets each gathering once per frame. A hidden
 *  tab pauses animation frames, so its messages would wait until it is shown; a timer runs on instead (a slip that arrives
 *  meanwhile must reach the bell while nobody looks). Returns `push` and the stop. */
export function perFrameBatcher(flush: (batch: ChannelMessage[]) => void): {
  push: (m: ChannelMessage) => void;
  stop: () => void;
} {
  let pending: ChannelMessage[] = [];
  let raf = 0;
  let timer = 0;
  const go = () => {
    raf = 0;
    timer = 0;
    const batch = pending;
    pending = [];
    flush(batch);
  };
  const schedule = () => {
    if (raf || timer) return;
    if (document.hidden) timer = window.setTimeout(go, 0);
    else raf = requestAnimationFrame(go);
  };
  const hide = () => {
    if (!document.hidden || !raf) return;
    cancelAnimationFrame(raf); // scheduled while shown, and the tab went away before the frame
    raf = 0;
    schedule();
  };
  document.addEventListener("visibilitychange", hide);
  return {
    push: (m) => {
      pending.push(m);
      schedule();
    },
    stop: () => {
      document.removeEventListener("visibilitychange", hide);
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    },
  };
}
