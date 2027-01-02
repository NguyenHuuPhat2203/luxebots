import {
  errorText,
  isSystemFailure,
  networkFailureText,
  SystemFailureError,
} from "../std/errors.ts";
import type { Json } from "../std/values.ts";
import { backoff, CALL_TIMEOUT_MS, jsonCall, readCapped } from "../std/web_call.ts";
import {
  awaitCloseAfterSocketError,
  type HandlerFailureReport,
  logHandlerFailure,
  NORMAL_CLOSE_CODE,
  platformSocket,
  RECONNECT_CLOSE_CODE,
  type WebSocketLike,
} from "./chat_transport.ts";

export type { WebSocketLike } from "./chat_transport.ts";

const API = "https://slack.com/api/";
const FILES_ORIGIN = "https://files.slack.com";
const HOOKS_ORIGIN = "https://hooks.slack.com";
export const MESSAGE_CHARS = 3500;
const ANSWER_CHARS = 100;
const DEFAULT_BACKOFF_MS = 1000;
const DEFAULT_RETRY_AFTER_S = 1;

function hasOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

const FATAL_ERRORS: ReadonlySet<string> = new Set([
  "invalid_auth",
  "not_authed",
  "account_inactive",
  "token_revoked",
]);
const FORM_METHODS: ReadonlySet<string> = new Set([
  "auth.test",
  "apps.connections.open",
  "bots.info",
  "users.info",
  "conversations.replies",
]);

export class SlackError extends SystemFailureError {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface DownloadOptions {
  readonly signal?: AbortSignal;
  readonly limit?: number;
}

export interface WebApi {
  call(method: string, params?: Json, options?: { signal?: AbortSignal }): Promise<Json>;
  download(url: string, options?: DownloadOptions): Promise<Uint8Array>;
  respond(url: string, body: Json, signal?: AbortSignal): Promise<void>;
}

export interface SocketApi {
  readonly error: string;
  run(signal: AbortSignal): Promise<void>;
}

interface SlackAnswer {
  readonly ok: boolean;
  readonly error: string | null;
  readonly messages: readonly string[];
}

function jsonObjectOf(value: unknown): Json {
  return typeof value === "object" && value !== null ? (value as Json) : {};
}

function slackAnswerOf(body: unknown): SlackAnswer {
  const answer: Json = jsonObjectOf(body);
  const { messages } = jsonObjectOf(answer.response_metadata);
  return {
    ok: answer.ok === true,
    error: answer.error == null ? null : String(answer.error),
    messages: Array.isArray(messages) ? messages.map(String) : [],
  };
}

function refusalOf(response: Response, body: unknown): SlackError | null {
  const answer: SlackAnswer = slackAnswerOf(body);
  if (!response.ok) {
    return new SlackError(
      answer.error ?? String(response.status),
      `Slack answered ${response.status} ${answer.error ?? ""}`.trim(),
    );
  }
  if (answer.ok) return null;
  const code: string = answer.error ?? "unknown_error";
  const details: string = answer.messages.length ? ` (${answer.messages.join("; ")})` : "";
  return new SlackError(code, `Slack answered ${code}${details}`);
}

function retryAfterSeconds(response: Response): number {
  const seconds: number = Number(response.headers.get("Retry-After") ?? Number.NaN);
  return Number.isNaN(seconds) || seconds < 0 ? DEFAULT_RETRY_AFTER_S : seconds;
}

function formOf(params: Json): string {
  const fields: [string, string][] = Object.entries(params).map(([key, value]) => [
    key,
    String(value),
  ]);
  return new URLSearchParams(Object.fromEntries(fields)).toString();
}

export class Web {
  private readonly token: string;
  private readonly fetchFn: typeof fetch;

  constructor(token: string, fetchFn: typeof fetch = fetch) {
    this.token = token;
    this.fetchFn = fetchFn;
  }

  async call(
    method: string,
    params: Json = {},
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<Json> {
    const isForm: boolean = FORM_METHODS.has(method);
    const { response, json } = await jsonCall({
      fetchFn: this.fetchFn,
      url: `${API}${method}`,
      init: {
        method: "POST",
        body: isForm ? formOf(params) : JSON.stringify(params),
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": isForm
            ? "application/x-www-form-urlencoded"
            : "application/json; charset=utf-8",
        },
      },
      service: "Slack",
      signal,
      retryAfter: retryAfterSeconds,
    });
    const refusal: SlackError | null = refusalOf(response, json);
    if (refusal) throw refusal;
    return json;
  }

  async download(
    url: string,
    { signal, limit = Number.POSITIVE_INFINITY }: DownloadOptions = {},
  ): Promise<Uint8Array> {
    if (!hasOrigin(url, FILES_ORIGIN))
      throw new SystemFailureError("Slack file not downloaded: not a Slack file url");
    try {
      const response: Response = await this.fetchFn(url, {
        headers: { Authorization: `Bearer ${this.token}` },
        signal: signal ?? AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(response.statusText);
      if (response.headers.get("Content-Type")?.startsWith("text/html")) {
        await cancelIfOpen(response);
        throw new Error("Slack asked for a sign-in (is the files:read scope granted?)");
      }
      return await readCapped(response, limit);
    } catch (error) {
      throw new SystemFailureError(`Slack file not downloaded: ${networkFailureText(error)}`);
    }
  }

  async respond(url: string, body: Json, signal?: AbortSignal): Promise<void> {
    if (!hasOrigin(url, HOOKS_ORIGIN))
      throw new SystemFailureError("Slack answer not sent: not a Slack response url");
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json; charset=utf-8" },
        signal: signal ?? AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (error) {
      throw new SystemFailureError(`Slack unreachable: ${networkFailureText(error)}`);
    }
    if (!response.ok) {
      const answer: string = (await textOrEmpty(response)).trim().slice(0, ANSWER_CHARS);
      throw new SystemFailureError(`Slack answered ${response.status} ${answer}`.trim());
    }
  }
}

async function textOrEmpty(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

async function cancelIfOpen(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    return;
  }
}

export interface SocketTiming {
  readonly backoffMs?: number;
}

export interface SocketOptions {
  readonly socket?: (url: string) => WebSocketLike;
  readonly timing?: SocketTiming;
  readonly fetchFn?: typeof fetch;
  readonly onError?: HandlerFailureReport;
}

interface SlackFrame {
  readonly type: string;
  readonly envelope_id: string;
  readonly payload: Json;
  readonly accepts_response_payload: boolean;
  readonly reason: string;
}

function slackFrameOf(text: string): SlackFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const frame: Json = jsonObjectOf(parsed);
  return {
    type: String(frame.type ?? ""),
    envelope_id: typeof frame.envelope_id === "string" ? frame.envelope_id : "",
    payload: jsonObjectOf(frame.payload),
    accepts_response_payload: frame.accepts_response_payload === true,
    reason: typeof frame.reason === "string" ? frame.reason : "",
  };
}

export type Reply = Json | undefined;

interface SessionEnd {
  readonly code: number;
  readonly wasGreeted: boolean;
  readonly isReplacementAsked: boolean;
  readonly reason: string;
}

export class Socket {
  private failure: string = "";
  private failures: number = 0;
  private readonly web: Web;
  private readonly onEvent: (type: string, payload: Json) => Reply;
  private readonly socket: (url: string) => WebSocketLike;
  private readonly onError: HandlerFailureReport;
  private readonly backoffMs: number;

  constructor(
    appToken: string,
    onEvent: (type: string, payload: Json) => Reply,
    options: SocketOptions = {},
  ) {
    const { socket = platformSocket, timing = {}, fetchFn = fetch, onError } = options;
    this.web = new Web(appToken, fetchFn);
    this.onEvent = onEvent;
    this.socket = socket;
    this.onError = onError ?? logHandlerFailure("Slack");
    this.backoffMs = timing.backoffMs ?? DEFAULT_BACKOFF_MS;
  }

  get error(): string {
    return this.failure;
  }

  async run(signal: AbortSignal): Promise<void> {
    this.failure = "";
    this.failures = 0;
    let isStopped: boolean = false;
    while (!isStopped && !signal.aborted) {
      let url: string;
      try {
        url = String((await this.web.call("apps.connections.open", {}, { signal })).url ?? "");
      } catch (error) {
        isStopped = await this.stopsAfterRefusal(error, signal);
        continue;
      }
      isStopped = await this.stopsAfterSession(await this.session(url, signal), signal);
    }
  }

  private async stopsAfterRefusal(error: unknown, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return true;
    if (!isSystemFailure(error)) throw error;
    if (error instanceof SlackError && FATAL_ERRORS.has(error.code)) {
      this.failure = errorText(error);
      return true;
    }
    this.failure = `${errorText(error)}, retrying`;
    await backoff(this.backoffMs, this.failures++, signal);
    return false;
  }

  private async stopsAfterSession(ended: SessionEnd, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return true;
    if (ended.reason === "link_disabled") {
      this.failure = "Slack closed the link: Socket Mode is off for the app";
      return true;
    }
    if (ended.wasGreeted) this.failures = 0;
    if (ended.isReplacementAsked) return false;
    this.failure = `closed ${ended.code}, reconnecting`;
    await backoff(this.backoffMs, this.failures++, signal);
    return false;
  }

  private session(url: string, signal: AbortSignal): Promise<SessionEnd> {
    const { promise, resolve } = Promise.withResolvers<SessionEnd>();
    const socket: WebSocketLike = this.socket(url);
    let wasGreeted: boolean = false;
    const end = (code: number, isReplacementAsked: boolean = false, reason: string = ""): void => {
      signal.removeEventListener("abort", onAbort);
      resolve({ code, wasGreeted, isReplacementAsked, reason });
    };
    const onAbort = (): void => {
      socket.close(NORMAL_CLOSE_CODE);
      end(NORMAL_CLOSE_CODE);
    };
    signal.addEventListener("abort", onAbort);
    socket.addEventListener("close", (event) => end(event.code));
    socket.addEventListener("error", awaitCloseAfterSocketError);
    socket.addEventListener("message", (event) => {
      const frame: SlackFrame | null = slackFrameOf(String(event.data));
      if (frame === null) {
        socket.close(RECONNECT_CLOSE_CODE);
        end(RECONNECT_CLOSE_CODE);
      } else if (frame.type === "hello") {
        wasGreeted = true;
        this.failure = "";
      } else if (frame.type === "disconnect") {
        socket.close(NORMAL_CLOSE_CODE);
        end(NORMAL_CLOSE_CODE, true, frame.reason);
      } else if (frame.envelope_id) {
        this.acknowledge(socket, frame);
      }
    });
    return promise;
  }

  private acknowledge(socket: WebSocketLike, frame: SlackFrame): void {
    socket.send(JSON.stringify({ envelope_id: frame.envelope_id, payload: this.replyTo(frame) }));
  }

  private replyTo(frame: SlackFrame): Reply {
    try {
      const reply: Reply = this.onEvent(frame.type, frame.payload);
      return frame.accepts_response_payload ? reply : undefined;
    } catch (error) {
      this.onError(error);
      return undefined;
    }
  }
}
