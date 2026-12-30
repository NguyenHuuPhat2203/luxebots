// What the stream does with each message: which of the feed's lists it moves, whether the raw listeners and the transcript
// hear it, and one update per frame for the lines. No React state is made here; `useFeed` gives it the setters.
import { type RefObject, useEffect } from "react";
import type { ChannelMessage, RateLimit } from "../../src/core/wire.ts";
import { applyBatch, resets } from "./feed";
import { unsteered } from "./steer_marks";
import { perFrameBatcher, openStream } from "./event_stream";
import { FEEDS } from "./types";

/** What a stream message does besides what its type's list does with it: `line` goes on to the raw listeners and into the
 *  transcript, `heard` only to the raw listeners (a `turn`: the office hears it, no line of any transcript), `own` to
 *  neither (the list it moves is all it is for). */
export type StreamTarget = "line" | "heard" | "own";

/** What the stream moves: each list's own function, and the quick refresh of the chats' costs. */
export type Moves = {
  loadConns: () => void | Promise<void>;
  applyJob: (m: Extract<ChannelMessage, { type: "job" }>) => void;
  applyQueue: (m: Extract<ChannelMessage, { type: "queue" }>) => void;
  applyTurn: (m: Extract<ChannelMessage, { type: "turn" }>) => void;
  markRead: (id: string) => void;
  refreshSoon: () => void;
};

/** What each message type does beyond the transcript: the list it moves, and the chats' costs it moves. A new message
 *  type is a compile error until it has a row. */
export function makeHandlers(d: Moves): {
  [K in ChannelMessage["type"]]: (m: Extract<ChannelMessage, { type: K }>) => StreamTarget;
} {
  const line = (): StreamTarget => "line";
  const own =
    <M>(fn: (m: M) => void) =>
    (m: M): StreamTarget => {
      fn(m);
      return "own";
    };

  return {
    connections: own(() => void d.loadConns()), // a request or a user changed
    job: own(d.applyJob), // a check's progress, which the jobs panel reads
    queue: own(d.applyQueue), // a chat's follow-ups changed, which the dock reads
    delivered: own((m) => d.markRead(m.client)), // the developer read a steer: its card and the line's note read it
    turn: (m) => {
      d.applyTurn(m);
      if (!m.running) d.refreshSoon();
      return "heard"; // the office hears it (a Stop sends no tool_result)
    },
    human: (m) => {
      // A human line the server did not tell to the developer became a turn of its own: no `delivered` follows, so its
      // steer card (if this page sent it) is done now. The line itself goes on into the transcript.
      const alone = unsteered(m);
      if (alone) d.markRead(alone);
      d.refreshSoon();
      return "line";
    },
    notify: (m) => {
      if (FEEDS.includes(m.channel)) d.refreshSoon();
      return "line";
    },
    trace: (m) => {
      if (m.kind === "result") d.refreshSoon();
      return "line";
    },
    state: line,
    fork: line,
    reset: () => {
      d.refreshSoon(); // a chat deleted in another window
      return "line";
    },
    project: line,
    ask: line,
    decision: line,
  };
}

/** What the stream's lines move: the transcript, the slips the batch touches, the quota and the features. */
export type StreamSetters = {
  loaded: RefObject<Set<string>>;
  setMsgs: (fn: (p: ChannelMessage[]) => ChannelMessage[]) => void;
  setRate: (rate: RateLimit) => void;
  applySlipBatch: (batch: readonly ChannelMessage[]) => void;
  refreshFeatures: () => void | Promise<void>;
  /** the server shows another project now (the picker, or an editor's turn) */
  onProject: () => void;
};

/** One update per frame from a batch of lines. */
function flushOf(d: StreamSetters) {
  return (batch: ChannelMessage[]) => {
    if (batch.some((m) => m.type === "project")) d.onProject();
    // `reset` (/clear, /delete, a deleted chat): forget that channel's lines; history reloads on next select.
    for (const id of resets(batch)) d.loaded.current.delete(id);
    d.setMsgs((p) => applyBatch(p, batch));
    d.applySlipBatch(batch);
    const rl = batch.findLast(
      (m): m is Extract<ChannelMessage, { kind: "rate_limit" }> =>
        m.type === "trace" && m.kind === "rate_limit",
    );
    if (rl) d.setRate(rl.input);
    if (batch.some((m) => m.type !== "trace" || m.kind === "result")) void d.refreshFeatures();
  };
}

/** The lists the stream says were lost when it dropped: asked again after it comes back. */
export type Resync = {
  resyncJobs: () => void | Promise<void>;
  refreshSlips: () => void | Promise<void>;
  refreshQueues: () => void | Promise<void>;
  resyncChats: () => void | Promise<void>;
};

/** Opens the stream while the page lives and sends each message where its type's row says: `listeners` hear the raw
 *  ones, the transcript gets the `line`s (coalesced per frame). The functions given must be stable. */
export function useFeedStream(
  d: Omit<Moves, "refreshSoon"> &
    StreamSetters &
    Resync & { listeners: RefObject<Set<(m: ChannelMessage) => void>>; refreshChats: () => void },
) {
  const { listeners, refreshChats, loadConns, applyJob, applyQueue, applyTurn, markRead } = d;
  const { loaded, setMsgs, setRate, applySlipBatch, refreshFeatures, onProject } = d;
  const { resyncJobs, refreshSlips, refreshQueues, resyncChats } = d;
  useEffect(() => {
    let chatTimer = 0;
    const refreshSoon = () => {
      clearTimeout(chatTimer);
      chatTimer = window.setTimeout(refreshChats, 500); // the chat's cost moved
    };
    const handlers = makeHandlers({
      loadConns,
      applyJob,
      applyQueue,
      applyTurn,
      markRead,
      refreshSoon,
    });
    const gathering = perFrameBatcher(
      flushOf({ loaded, setMsgs, setRate, applySlipBatch, refreshFeatures, onProject }),
    );
    const close = openStream({
      onMessage: (m) => {
        const route = (handlers[m.type] as (m: ChannelMessage) => StreamTarget)(m);
        if (route !== "own") for (const fn of listeners.current) fn(m);
        if (route === "line") gathering.push(m);
      },
      // What the stream said while it was down is lost: the server's lists say what is true now.
      onReopen: () => {
        void resyncJobs();
        void refreshSlips();
        void refreshQueues();
        void resyncChats();
      },
    });
    return () => {
      close();
      gathering.stop();
      clearTimeout(chatTimer);
    };
  }, [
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
  ]);
}
