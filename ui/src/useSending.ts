import { useCallback, useRef, useState } from "react";
import type { ForkBody, PdfSpot } from "../../src/core/wire.ts";
import { lobbyBody, post } from "./api";
import type { Draft, Pic } from "./composer";
import { gather, type Queued } from "./dock";
import {
  deliver,
  dequeue,
  followUp,
  type Ports,
  sendDraft,
  sendNext,
  steer,
  stop,
  takeBack,
  takeCard,
} from "./send_protocol";
import type { Mode, ModelPick, TaskLocation } from "./types";
import type { useFeed } from "./useFeed";
import { useQueues } from "./useQueues";

/** What comes back to the composer: the messages joined, and a new `n` each time so the composer tells one return from another. */
export type Refill = { text: string; images: Queued["images"]; n: number };

/** Everything the open chat's human can do with a message: send, steer, queue, take back, stop, fork. `sending.ts` is the
 *  protocol; this wires it to the feed (its turns, queues and notes), the queue's state and the composer's refill. */
export function useSending(a: {
  feed: Pick<
    ReturnType<typeof useFeed>,
    "notify" | "startTurn" | "abortTurn" | "queues" | "turns" | "marks" | "markBack"
  >;
  selected: string;
  pick: ModelPick & { mode?: Mode; place?: TaskLocation };
  turnRuns: boolean;
  setSelected: (chat: string) => void;
}) {
  const { feed, selected: chat, turnRuns } = a;
  const queue = useQueues(feed.queues, feed.turns.ended, feed.marks);
  const [refill, setRefill] = useState<Refill | null>(null);
  const inflight = useRef(new Map<string, Promise<boolean>>());
  const give = useCallback((drafts: readonly Queued[]) => {
    if (drafts.length) setRefill((r) => ({ ...gather(drafts), n: (r?.n ?? 0) + 1 }));
  }, []);
  const ports: Ports = {
    post,
    pick: a.pick,
    begin: feed.startTurn,
    abort: feed.abortTurn,
    notify: feed.notify,
    queue,
    give,
    markBack: feed.markBack,
    inflight: inflight.current,
    newId: () => crypto.randomUUID(),
  };
  /** A new chat from the human's message at log row `row` of the open chat; it opens, with the message in its composer, or
   *  (`resend`) with these words sent in it at once. A refusal (a message of an older build) is a line in the open chat. */
  const forkFrom = async (row: number, resend: string | null) => {
    const r = await post<ForkBody>("/api/chats/fork", { channel: chat, message: row });
    if (!r.ok) return feed.notify(chat, r.error);
    a.setSelected(r.body.channel);
    if (resend === null) setRefill((f) => ({ text: r.body.text, images: [], n: (f?.n ?? 0) + 1 }));
    else void deliver(ports, r.body.channel, resend, []);
  };
  /** A question asked in a PDF -> why the server did not take it, or "": it has a turn of its own, so that its answer is one.
   *  A task it starts works in the project's folder: a copy may lack the PDF. */
  const askIn = async (text: string, images: readonly Pic[], about: PdfSpot) => {
    const { mode, place } = a.pick;
    const pick = {
      ...a.pick,
      ...(mode && { mode: mode === "team" ? ("one" as const) : mode }),
      ...(place && { place: "folder" as const }),
    };
    const began = !turnRuns && feed.startTurn(chat);
    const kind = turnRuns ? "follow_up" : undefined;
    const sent = { kind, id: crypto.randomUUID(), about } as const;
    const r = await post("/api/lobby", lobbyBody(text, chat, pick, images, sent));
    if (!r.ok && began) feed.abortTurn(chat);
    return r.ok ? "" : r.error;
  };
  return {
    queue,
    refill,
    askIn,
    /** a line typed in `to` (the open chat unless named) as if by the composer, no images */
    send: (text: string, to = chat) => deliver(ports, to, text, []),
    /** the composer's draft: refused, it comes back there */
    onSend: (d: Draft) => sendDraft(ports, chat, d, turnRuns),
    /** a draft that waits for the turn of `to` (the open chat unless named); with none it goes at once */
    onFollowUp: (d: Draft, to = chat) =>
      followUp(ports, to, d, to === chat ? turnRuns : feed.turns.running.has(to)),
    onDequeue: () => void dequeue(ports, chat),
    onNext: () => sendNext(ports, chat),
    onStop: () => stop(ports, chat),
    forkFrom,
    /** Steer now: a follow-up of the server's queue goes into the running turn */
    onPromote: (id: string) =>
      void takeCard(ports, chat, id).then((m) => {
        if (m) steer(ports, chat, m);
      }),
    /** Edit: a follow-up back into the composer */
    onEdit: (id: string) =>
      void takeCard(ports, chat, id).then((m) => {
        if (m) give([m]);
      }),
    onTakeBack: (id: string) => {
      const m = queue.now(chat).steer.find((s) => s.id === id);
      if (m) void takeBack(ports, chat, m);
    },
    onDelete: (id: string) => void takeCard(ports, chat, id),
  };
}

export type MessageActions = ReturnType<typeof useSending>;
