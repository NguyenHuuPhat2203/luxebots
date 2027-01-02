import type { ChannelMessage } from "../../src/core/wire.ts";
import { projectUrl, streamStep } from "./api.ts";

export type StreamListeners = {
  onMessage: (message: ChannelMessage) => void;
  onReopen: () => void;
};

export type FrameBatcher = {
  push: (message: ChannelMessage) => void;
  stop: () => void;
};

function channelMessageOf(data: string): ChannelMessage {
  const value: unknown = JSON.parse(data);
  if (typeof value !== "object" || value === null || !("type" in value))
    throw new TypeError("a stream message has no type");
  return value as ChannelMessage;
}

export function openStream({ onMessage, onReopen }: StreamListeners): () => void {
  const source = new EventSource(projectUrl("/api/stream"));
  let hasOpened = false;
  source.onopen = (): void => {
    if (hasOpened) onReopen();
    hasOpened = true;
  };
  source.onmessage = (event: MessageEvent<string>): void => {
    const message = channelMessageOf(event.data);
    const step = streamStep(message);
    if (step === "drop") return;
    if (step === "deliver_last") source.close();
    onMessage(message);
  };
  return (): void => source.close();
}

export function perFrameBatcher(flush: (batch: ChannelMessage[]) => void): FrameBatcher {
  let pending: ChannelMessage[] = [];
  let frameRequest = 0;
  let timer = 0;
  const flushPending = (): void => {
    frameRequest = 0;
    timer = 0;
    const batch = pending;
    pending = [];
    flush(batch);
  };
  const schedule = (): void => {
    if (frameRequest || timer) return;
    if (document.hidden) timer = window.setTimeout(flushPending, 0);
    else frameRequest = requestAnimationFrame(flushPending);
  };
  const rescheduleWhenHidden = (): void => {
    if (!document.hidden || !frameRequest) return;
    cancelAnimationFrame(frameRequest);
    frameRequest = 0;
    schedule();
  };
  document.addEventListener("visibilitychange", rescheduleWhenHidden);
  return {
    push: (message: ChannelMessage): void => {
      pending.push(message);
      schedule();
    },
    stop: (): void => {
      document.removeEventListener("visibilitychange", rescheduleWhenHidden);
      cancelAnimationFrame(frameRequest);
      clearTimeout(timer);
    },
  };
}
