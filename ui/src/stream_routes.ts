import type { RefObject } from "react";
import type { ChannelMessage, RateLimit } from "../../src/core/wire.ts";
import { applyBatch, type ChannelLines, resetChannels } from "./feed";
import { unsteered } from "./steer_marks";
import { FEEDS } from "./types";

export type StreamTarget = "transcript" | "listenersOnly" | "listOnly" | "nextFrame";

export type MessageOfType<Type extends ChannelMessage["type"]> = Extract<
  ChannelMessage,
  { type: Type }
>;

export type ListMoves = {
  loadConns: () => void | Promise<void>;
  applyJob: (message: MessageOfType<"job">) => void;
  applyQueue: (message: MessageOfType<"queue">) => void;
  applyTurn: (message: MessageOfType<"turn">) => void;
  markRead: (id: string) => void;
  refreshSoon: () => void;
};

export type StreamHandlers = {
  [Type in ChannelMessage["type"]]: (message: MessageOfType<Type>) => StreamTarget;
};

const toTranscript = (): StreamTarget => "transcript";

function listOnly<Message>(move: (message: Message) => void): (message: Message) => StreamTarget {
  return (message: Message): StreamTarget => {
    move(message);
    return "listOnly";
  };
}

export function makeHandlers(moves: ListMoves): StreamHandlers {
  return {
    connections: listOnly(() => void moves.loadConns()),
    job: (): StreamTarget => "nextFrame",
    queue: listOnly(moves.applyQueue),
    delivered: listOnly((message: MessageOfType<"delivered">) => moves.markRead(message.client)),
    turn: (message: MessageOfType<"turn">): StreamTarget => {
      moves.applyTurn(message);
      if (!message.running) moves.refreshSoon();
      return "listenersOnly";
    },
    human: (message: MessageOfType<"human">): StreamTarget => {
      const ownTurnCard = unsteered(message);
      if (ownTurnCard) moves.markRead(ownTurnCard);
      moves.refreshSoon();
      return "transcript";
    },
    notify: (message: MessageOfType<"notify">): StreamTarget => {
      if (FEEDS.includes(message.channel)) moves.refreshSoon();
      return "transcript";
    },
    trace: (message: MessageOfType<"trace">): StreamTarget => {
      if (message.kind === "result") moves.refreshSoon();
      return "transcript";
    },
    state: toTranscript,
    fork: toTranscript,
    reset: (): StreamTarget => {
      moves.refreshSoon();
      return "transcript";
    },
    project: toTranscript,
    ask: toTranscript,
    decision: toTranscript,
  };
}

export function targetOf<Type extends ChannelMessage["type"]>(
  handlers: StreamHandlers,
  message: MessageOfType<Type> & { type: Type },
): StreamTarget {
  const handle: (received: MessageOfType<Type>) => StreamTarget = handlers[message.type];
  return handle(message);
}

export type StreamSetters = {
  loaded: RefObject<Set<string>>;
  setChannels: (update: (previous: ChannelLines) => ChannelLines) => void;
  setRate: (rate: RateLimit) => void;
  applyJob: ListMoves["applyJob"];
  applySlipBatch: (batch: readonly ChannelMessage[]) => void;
  refreshFeatures: () => void | Promise<void>;
  onProject: (project: string) => void;
};

type RateLimitTrace = Extract<ChannelMessage, { kind: "rate_limit" }>;

const isRateLimitTrace = (message: ChannelMessage): message is RateLimitTrace =>
  message.type === "trace" && message.kind === "rate_limit";

function applyLines(setters: StreamSetters, lines: ChannelMessage[]): void {
  const moved = lines.findLast((message) => message.type === "project");
  if (moved) setters.onProject(moved.repo);
  for (const channel of resetChannels(lines)) setters.loaded.current.delete(channel);
  setters.setChannels((previous) => applyBatch(previous, lines));
  setters.applySlipBatch(lines);
  const rateLimitLine = lines.findLast(isRateLimitTrace);
  if (rateLimitLine) setters.setRate(rateLimitLine.input);
  if (lines.some((message) => message.type !== "trace" || message.kind === "result"))
    void setters.refreshFeatures();
}

export function flushInto(setters: StreamSetters): (batch: ChannelMessage[]) => void {
  return (batch: ChannelMessage[]): void => {
    const lines: ChannelMessage[] = [];
    for (const message of batch) {
      if (message.type === "job") setters.applyJob(message);
      else lines.push(message);
    }
    if (lines.length > 0) applyLines(setters, lines);
  };
}
