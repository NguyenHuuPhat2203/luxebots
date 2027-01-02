import { networkFailureText, SystemFailureError } from "../std/errors.ts";
import type { Json } from "../std/values.ts";
import { backoff, CALL_TIMEOUT_MS, jsonCall, readCapped, sleepQuietly } from "../std/web_call.ts";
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

const API = "https://discord.com/api/v10";
const GATEWAY_QUERY = "?v=10&encoding=json";
const GATEWAY = `wss://gateway.discord.gg/${GATEWAY_QUERY}`;
export const DIRECT_MESSAGES: number = 1 << 12;
export const GUILD_MESSAGES: number = 1 << 9;
export const MESSAGE_CONTENT: number = 1 << 15;
export const MESSAGE_CHARS = 2000;

const CLOSE = {
  AUTHENTICATION_FAILED: 4004,
  INVALID_SEQUENCE: 4007,
  SESSION_TIMED_OUT: 4009,
  INVALID_SHARD: 4010,
  SHARDING_REQUIRED: 4011,
  INVALID_API_VERSION: 4012,
  INVALID_INTENTS: 4013,
  DISALLOWED_INTENTS: 4014,
} as const;
const FATAL_CLOSES: ReadonlySet<number> = new Set([
  CLOSE.AUTHENTICATION_FAILED,
  CLOSE.INVALID_SHARD,
  CLOSE.SHARDING_REQUIRED,
  CLOSE.INVALID_API_VERSION,
  CLOSE.INVALID_INTENTS,
  CLOSE.DISALLOWED_INTENTS,
]);
const NOT_RESUMABLE_CLOSES: ReadonlySet<number> = new Set([
  CLOSE.INVALID_SEQUENCE,
  CLOSE.SESSION_TIMED_OUT,
]);
const OPCODE = {
  DISPATCH: 0,
  HEARTBEAT: 1,
  IDENTIFY: 2,
  RESUME: 6,
  RECONNECT: 7,
  INVALID_SESSION: 9,
  HELLO: 10,
  HEARTBEAT_ACK: 11,
} as const;
const DEFAULT_HEARTBEAT_MS = 41_250;
const DEFAULT_BACKOFF_MS = 1000;
const DEFAULT_INVALID_SESSION_MS = 1000;
const INVALID_SESSION_JITTER = 4;

export interface RequestOptions {
  readonly body?: unknown;
  readonly signal?: AbortSignal;
}

export interface DownloadOptions {
  readonly signal?: AbortSignal;
  readonly limit?: number;
}

export interface RestApi {
  call(method: string, path: string, options?: RequestOptions): Promise<Json | undefined>;
  download(url: string, options?: DownloadOptions): Promise<Uint8Array>;
}

export interface GatewayApi {
  readonly error: string;
  run(signal: AbortSignal): Promise<void>;
}

interface DiscordError {
  readonly message: string;
  readonly retry_after: number;
}

interface DiscordFrame {
  readonly op: number;
  readonly t: string;
  readonly s: number | null;
  readonly d: unknown;
}

interface DiscordReady {
  readonly session_id: string;
  readonly resume_gateway_url: string;
}

function jsonObjectOf(value: unknown): Json {
  return typeof value === "object" && value !== null ? (value as Json) : {};
}

function discordErrorOf(body: unknown): DiscordError {
  const answer: Json = jsonObjectOf(body);
  return {
    message: String(answer.message ?? ""),
    retry_after: Number(answer.retry_after ?? 1),
  };
}

function discordReadyOf(data: unknown): DiscordReady {
  const ready: Json = jsonObjectOf(data);
  return {
    session_id: String(ready.session_id ?? ""),
    resume_gateway_url: String(ready.resume_gateway_url ?? ""),
  };
}

function discordFrameOf(text: string): DiscordFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const frame: Json = jsonObjectOf(parsed);
  if (typeof frame.op !== "number") return null;
  return {
    op: frame.op,
    t: typeof frame.t === "string" ? frame.t : "",
    s: typeof frame.s === "number" ? frame.s : null,
    d: frame.d,
  };
}

export class Rest {
  private readonly token: string;
  private readonly fetchFn: typeof fetch;

  constructor(token: string, fetchFn: typeof fetch = fetch) {
    this.token = token;
    this.fetchFn = fetchFn;
  }

  async call(
    method: string,
    path: string,
    { body, signal }: RequestOptions = {},
  ): Promise<Json | undefined> {
    const { response, text, json } = await jsonCall({
      fetchFn: this.fetchFn,
      url: `${API}${path}`,
      init: {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: {
          Authorization: `Bot ${this.token}`,
          "User-Agent": "DiscordBot (luxebots, 1.0)",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
      },
      service: "Discord",
      signal,
      retryAfter: (_: Response, answer: Json): number => discordErrorOf(answer).retry_after,
    });
    if (!response.ok) {
      const { message } = discordErrorOf(json);
      throw new SystemFailureError(`Discord answered ${response.status} ${message}`.trim());
    }
    return text ? json : undefined;
  }

  async download(
    url: string,
    { signal, limit = Number.POSITIVE_INFINITY }: DownloadOptions = {},
  ): Promise<Uint8Array> {
    try {
      const response: Response = await this.fetchFn(url, {
        signal: signal ?? AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(response.statusText);
      return await readCapped(response, limit);
    } catch (error) {
      throw new SystemFailureError(`Discord file not downloaded: ${networkFailureText(error)}`);
    }
  }
}

class Heartbeat {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private isAcknowledged: boolean = true;
  private readonly beat: () => void;
  private readonly onSilence: () => void;

  constructor(beat: () => void, onSilence: () => void) {
    this.beat = beat;
    this.onSilence = onSilence;
  }

  start(periodMs: number): void {
    this.schedule(periodMs, periodMs * Math.random());
  }

  acknowledge(): void {
    this.isAcknowledged = true;
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private schedule(periodMs: number, delayMs: number): void {
    this.timer = setTimeout(() => this.tick(periodMs), delayMs);
  }

  private tick(periodMs: number): void {
    if (!this.isAcknowledged) {
      this.onSilence();
      return;
    }
    this.isAcknowledged = false;
    this.beat();
    this.schedule(periodMs, periodMs);
  }
}

interface Connection {
  readonly socket: WebSocketLike;
  readonly heartbeat: Heartbeat;
  send(opcode: number, data: unknown): void;
  end(code: number): void;
}

export interface GatewayTiming {
  readonly heartbeatMs?: number;
  readonly backoffMs?: number;
  readonly invalidSessionMs?: number;
}

export interface GatewayOptions {
  readonly socket?: (url: string) => WebSocketLike;
  readonly timing?: GatewayTiming;
  readonly onError?: HandlerFailureReport;
}

export class Gateway {
  private failure: string = "";
  private readonly token: string;
  private readonly intents: number;
  private readonly onEvent: (type: string, data: Json) => void | Promise<void>;
  private readonly socket: (url: string) => WebSocketLike;
  private readonly onError: HandlerFailureReport;
  private readonly fixedHeartbeatMs: number | undefined;
  private readonly backoffMs: number;
  private readonly invalidSessionMs: number;
  private announcedHeartbeatMs: number = DEFAULT_HEARTBEAT_MS;
  private sessionId: string = "";
  private resumeUrl: string = "";
  private sequence: number | null = null;
  private failures: number = 0;
  private delivery: Promise<void> = Promise.resolve();
  private isSessionInvalid: boolean = false;

  constructor(
    token: string,
    intents: number,
    onEvent: (type: string, data: Json) => void | Promise<void>,
    options: GatewayOptions = {},
  ) {
    const { socket = platformSocket, timing = {}, onError } = options;
    this.token = token;
    this.intents = intents;
    this.onEvent = onEvent;
    this.socket = socket;
    this.onError = onError ?? logHandlerFailure("Discord");
    this.fixedHeartbeatMs = timing.heartbeatMs;
    this.backoffMs = timing.backoffMs ?? DEFAULT_BACKOFF_MS;
    this.invalidSessionMs = timing.invalidSessionMs ?? DEFAULT_INVALID_SESSION_MS;
  }

  get error(): string {
    return this.failure;
  }

  async run(signal: AbortSignal): Promise<void> {
    this.failure = "";
    while (!signal.aborted) {
      const url: string =
        this.sessionId && this.resumeUrl ? `${this.resumeUrl}/${GATEWAY_QUERY}` : GATEWAY;
      const code: number = await this.connect(url, signal);
      if (signal.aborted) return;
      if (FATAL_CLOSES.has(code)) {
        this.failure = `Discord closed the connection with ${code}`;
        return;
      }
      await this.waitToReconnect(code, signal);
    }
  }

  private async waitToReconnect(code: number, signal: AbortSignal): Promise<void> {
    this.failure = `closed ${code}, reconnecting`;
    if (NOT_RESUMABLE_CLOSES.has(code)) this.forgetSession();
    if (this.isSessionInvalid) {
      this.isSessionInvalid = false;
      const jitterMs: number = Math.random() * INVALID_SESSION_JITTER * this.invalidSessionMs;
      await sleepQuietly(this.invalidSessionMs + jitterMs, signal);
    }
    await backoff(this.backoffMs, this.failures, signal);
    this.failures++;
  }

  private forgetSession(): void {
    this.sessionId = "";
    this.resumeUrl = "";
    this.sequence = null;
  }

  private connect(url: string, signal: AbortSignal): Promise<number> {
    const { promise, resolve } = Promise.withResolvers<number>();
    const socket: WebSocketLike = this.socket(url);
    const send = (opcode: number, data: unknown): void => {
      socket.send(JSON.stringify({ op: opcode, d: data }));
    };
    const end = (code: number): void => {
      heartbeat.stop();
      signal.removeEventListener("abort", onAbort);
      resolve(code);
    };
    const reconnect = (): void => {
      socket.close(RECONNECT_CLOSE_CODE);
      end(RECONNECT_CLOSE_CODE);
    };
    const heartbeat: Heartbeat = new Heartbeat(
      () => send(OPCODE.HEARTBEAT, this.sequence),
      reconnect,
    );
    const onAbort = (): void => {
      socket.close(NORMAL_CLOSE_CODE);
      end(NORMAL_CLOSE_CODE);
    };
    signal.addEventListener("abort", onAbort);
    socket.addEventListener("close", (event) => end(event.code));
    socket.addEventListener("error", awaitCloseAfterSocketError);
    socket.addEventListener("message", (event) => {
      const frame: DiscordFrame | null = discordFrameOf(String(event.data));
      if (frame === null) reconnect();
      else this.receive(frame, { socket, heartbeat, send, end });
    });
    return promise;
  }

  private receive(frame: DiscordFrame, connection: Connection): void {
    if (frame.s !== null) this.sequence = frame.s;
    switch (frame.op) {
      case OPCODE.HELLO:
        this.greet(frame.d, connection);
        break;
      case OPCODE.HEARTBEAT_ACK:
        connection.heartbeat.acknowledge();
        break;
      case OPCODE.HEARTBEAT:
        connection.send(OPCODE.HEARTBEAT, this.sequence);
        break;
      case OPCODE.RECONNECT:
      case OPCODE.INVALID_SESSION:
        this.drop(frame, connection);
        break;
      case OPCODE.DISPATCH:
        this.dispatch(frame.t, jsonObjectOf(frame.d));
        break;
    }
  }

  private drop(frame: DiscordFrame, connection: Connection): void {
    if (frame.op === OPCODE.INVALID_SESSION && !frame.d) {
      this.forgetSession();
      this.isSessionInvalid = true;
    }
    connection.socket.close(RECONNECT_CLOSE_CODE);
    connection.end(RECONNECT_CLOSE_CODE);
  }

  private greet(data: unknown, connection: Connection): void {
    const { heartbeat_interval: announced } = jsonObjectOf(data);
    if (typeof announced === "number") this.announcedHeartbeatMs = announced;
    connection.heartbeat.start(this.fixedHeartbeatMs ?? this.announcedHeartbeatMs);
    if (this.sessionId) {
      connection.send(OPCODE.RESUME, {
        token: this.token,
        session_id: this.sessionId,
        seq: this.sequence,
      });
    } else {
      connection.send(OPCODE.IDENTIFY, {
        token: this.token,
        intents: this.intents,
        properties: { os: process.platform, browser: "luxebots", device: "luxebots" },
      });
    }
  }

  private dispatch(type: string, data: Json): void {
    if (type === "READY") {
      const ready: DiscordReady = discordReadyOf(data);
      this.sessionId = ready.session_id;
      this.resumeUrl = ready.resume_gateway_url;
    }
    if (type === "READY" || type === "RESUMED") {
      this.failures = 0;
      this.failure = "";
    }
    this.delivery = this.delivery.then(() => this.onEvent(type, data)).catch(this.onError);
  }
}
