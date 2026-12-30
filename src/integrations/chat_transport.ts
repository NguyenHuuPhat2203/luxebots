import { errorText } from "../std/errors.ts";

export interface WebSocketLike {
  send(data: string): void;
  close(code?: number): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event: { code: number }) => void): void;
  addEventListener(type: "error", listener: (error: unknown) => void): void;
}

export const NORMAL_CLOSE_CODE = 1000;
export const RECONNECT_CLOSE_CODE = 4000;

export function platformSocket(url: string): WebSocketLike {
  return new WebSocket(url) as WebSocketLike;
}

export function awaitCloseAfterSocketError(): void {}

export type HandlerFailureReport = (error: unknown) => void;

export function logHandlerFailure(service: string): HandlerFailureReport {
  return (error: unknown): void => {
    console.error(`luxebots: ${service} event handler failed: ${errorText(error)}`);
  };
}

export function escapeHtmlText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
