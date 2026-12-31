import { useCallback, useMemo, useRef, useState } from "react";
import type { ForkBody, PdfSpot } from "../../src/core/wire.ts";
import type { StartBody } from "./agent_pick";
import { lobbyBody, post } from "./api";
import type { Draft, Pic } from "./composer";
import { joinDrafts, type Queued } from "./dock";
import {
  deliver,
  dequeue,
  followUp,
  type SendDependencies,
  sendDraft,
  sendNext,
  steer,
  stop,
  takeBack,
  takeCard,
} from "./send_protocol";
import type { ModelPick } from "./types";
import type { Feed } from "./useFeed";
import { type Queues, useQueues } from "./useQueues";

export type Refill = { text: string; images: Queued["images"]; sequence: number };

type SendingFeed = Pick<
  Feed,
  "notify" | "startTurn" | "abortTurn" | "queues" | "turns" | "marks" | "markBack"
>;

type Pick_ = ModelPick & StartBody;

type SendingDependencies = {
  feed: SendingFeed;
  selected: string;
  pick: Pick_;
  turnRuns: boolean;
  setSelected: (chat: string) => void;
};

export type MessageActions = {
  queue: Queues;
  refill: Refill | null;
  askIn: (text: string, images: readonly Pic[], about: PdfSpot) => Promise<string>;
  send: (text: string, chat?: string) => Promise<boolean>;
  onSend: (draft: Draft) => void;
  onFollowUp: (draft: Draft, chat?: string) => void;
  onDequeue: () => void;
  onNext: () => Promise<void>;
  onStop: () => Promise<void>;
  forkFrom: (row: number, resend: string | null) => Promise<void>;
  onPromote: (id: string) => void;
  onEdit: (id: string) => void;
  onTakeBack: (id: string) => void;
  onDelete: (id: string) => void;
};

type Refiller = {
  refill: Refill | null;
  give: (drafts: readonly Queued[]) => void;
  put: (text: string) => void;
};

function useRefiller(): Refiller {
  const [refill, setRefill] = useState<Refill | null>(null);
  const give = useCallback((drafts: readonly Queued[]) => {
    if (drafts.length)
      setRefill((previous) => ({ ...joinDrafts(drafts), sequence: (previous?.sequence ?? 0) + 1 }));
  }, []);
  const put = useCallback(
    (text: string) =>
      setRefill((previous) => ({ text, images: [], sequence: (previous?.sequence ?? 0) + 1 })),
    [],
  );
  return useMemo(() => ({ refill, give, put }), [refill, give, put]);
}

type CardActions = Pick<MessageActions, "onPromote" | "onEdit" | "onTakeBack" | "onDelete">;

function cardActions(ports: SendDependencies, chat: string, give: Refiller["give"]): CardActions {
  return {
    onPromote: (id: string) =>
      void takeCard(ports, chat, id).then((card) => {
        if (card) steer(ports, chat, card);
      }),
    onEdit: (id: string) =>
      void takeCard(ports, chat, id).then((card) => {
        if (card) give([card]);
      }),
    onTakeBack: (id: string): void => {
      const sent = ports.queue.now(chat).steer.find((candidate) => candidate.id === id);
      if (sent) void takeBack(ports, chat, sent);
    },
    onDelete: (id: string) => void takeCard(ports, chat, id),
  };
}

function pdfPick(pick: Pick_): Pick_ {
  const { mode, place, squad: _squad, ...kept } = pick;
  return {
    ...kept,
    ...(mode && { mode: mode === "team" ? "one" : mode }),
    ...(place && { place: "folder" }),
  };
}

function askInPdf({
  feed,
  selected,
  pick,
  turnRuns,
}: SendingDependencies): MessageActions["askIn"] {
  return async (text: string, images: readonly Pic[], about: PdfSpot): Promise<string> => {
    const began = !turnRuns && feed.startTurn(selected);
    const mode = turnRuns ? "follow_up" : undefined;
    const delivery = { mode, id: crypto.randomUUID(), about } as const;
    const body = lobbyBody(text, selected, pdfPick(pick), images, delivery);
    const reply = await post("/api/lobby", body);
    if (!reply.ok && began) feed.abortTurn(selected);
    return reply.ok ? "" : reply.error;
  };
}

type Wiring = SendingDependencies & { ports: SendDependencies; put: Refiller["put"] };

function forkFrom(wiring: Wiring): MessageActions["forkFrom"] {
  const { feed, selected, setSelected, ports, put } = wiring;
  return async (row: number, resend: string | null): Promise<void> => {
    const reply = await post<ForkBody>("/api/chats/fork", { channel: selected, message: row });
    if (!reply.ok) return feed.notify(selected, reply.error);
    setSelected(reply.body.channel);
    if (resend === null) put(reply.body.text);
    else void deliver(ports, reply.body.channel, resend, []);
  };
}

function turnActions(wiring: Wiring): Omit<MessageActions, "queue" | "refill" | keyof CardActions> {
  const { feed, selected: chat, turnRuns, ports } = wiring;
  return {
    askIn: askInPdf(wiring),
    send: (text: string, target = chat) => deliver(ports, target, text, []),
    onSend: (draft: Draft) => sendDraft(ports, chat, draft, turnRuns),
    onFollowUp: (draft: Draft, target = chat) =>
      followUp(ports, target, draft, target === chat ? turnRuns : feed.turns.running.has(target)),
    onDequeue: () => void dequeue(ports, chat),
    onNext: () => sendNext(ports, chat),
    onStop: () => stop(ports, chat),
    forkFrom: forkFrom(wiring),
  };
}

export function useSending(dependencies: SendingDependencies): MessageActions {
  const { feed, selected, pick, turnRuns, setSelected } = dependencies;
  const queue = useQueues(feed.queues, feed.turns.ended, feed.marks);
  const { refill, give, put } = useRefiller();
  const steerRequests = useRef(new Map<string, Promise<boolean>>());
  const { startTurn, abortTurn, notify, markBack } = feed;
  const ports = useMemo<SendDependencies>(
    () => ({
      post,
      pick,
      begin: startTurn,
      abort: abortTurn,
      notify,
      queue,
      give,
      markBack,
      inflight: steerRequests.current,
      newId: () => crypto.randomUUID(),
    }),
    [pick, startTurn, abortTurn, notify, queue, give, markBack],
  );
  const actions = useMemo(
    () => ({
      ...turnActions({ feed, selected, pick, turnRuns, setSelected, ports, put }),
      ...cardActions(ports, selected, give),
    }),
    [feed, selected, pick, turnRuns, setSelected, ports, put, give],
  );
  return useMemo(() => ({ queue, refill, ...actions }), [queue, refill, actions]);
}
