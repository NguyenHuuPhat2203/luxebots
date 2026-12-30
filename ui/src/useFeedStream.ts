import { type RefObject, useEffect, useRef } from "react";
import type { ChannelMessage } from "../../src/core/wire.ts";
import { openStream, perFrameBatcher } from "./event_stream";
import {
  flushInto,
  type ListMoves,
  makeHandlers,
  type StreamSetters,
  targetOf,
} from "./stream_routes";

const CHAT_COST_REFRESH_DELAY_MS = 500;

export type ListResync = {
  resyncJobs: () => void | Promise<void>;
  refreshSlips: () => void | Promise<void>;
  refreshQueues: () => void | Promise<void>;
  resyncChats: () => void | Promise<void>;
};

export type StreamWiring = {
  listeners: RefObject<Set<(message: ChannelMessage) => void>>;
  refreshChats: () => void;
  moves: Omit<ListMoves, "refreshSoon">;
  setters: Omit<StreamSetters, "applyJob">;
  resync: ListResync;
};

function connect({ listeners, refreshChats, moves, setters, resync }: StreamWiring): () => void {
  let chatTimer = 0;
  const refreshSoon = (): void => {
    clearTimeout(chatTimer);
    chatTimer = window.setTimeout(refreshChats, CHAT_COST_REFRESH_DELAY_MS);
  };
  const handlers = makeHandlers({ ...moves, refreshSoon });
  const batcher = perFrameBatcher(flushInto({ ...setters, applyJob: moves.applyJob }));
  const close = openStream({
    onMessage: (message: ChannelMessage): void => {
      const target = targetOf(handlers, message);
      if (target === "transcript" || target === "listenersOnly")
        for (const listen of listeners.current) listen(message);
      if (target === "transcript" || target === "nextFrame") batcher.push(message);
    },
    onReopen: (): void => {
      void resync.resyncJobs();
      void resync.refreshSlips();
      void resync.refreshQueues();
      void resync.resyncChats();
    },
  });
  return (): void => {
    close();
    batcher.stop();
    clearTimeout(chatTimer);
  };
}

export function useFeedStream(wiring: StreamWiring): void {
  const first = useRef(wiring);
  useEffect(() => connect(first.current), []);
}
