/**
 * Discord as a chat transport: REST calls over fetch, the Gateway (heartbeat, identify,
 * resume) over the platform WebSocket, and the cut of a reply into 2000-character
 * messages. The token is the secret (whoever holds it is the bot): it stays out of every error.
 */
import { sleep } from "../std/aio.ts";
import { type Json, OSError, reason } from "../std/compat.ts";

const API = "https://discord.com/api/v10";
const GATEWAY = "wss://gateway.discord.gg/?v=10&encoding=json";
export const DIRECT_MESSAGES = 1 << 12;
export const GUILD_MESSAGES = 1 << 9;
/** Privileged: a server's messages come with their words only when the owner turned it on (a mention always does). */
export const MESSAGE_CONTENT = 1 << 15;
export const LIMIT = 2000; // characters per message

const FATAL = new Set([4004, 4010, 4011, 4012, 4013, 4014]); // the token or the request is wrong: retrying cannot help
const NOT_RESUMABLE = new Set([4007, 4009]);

/** Waits `ms`; returns early when `signal` aborts. */
const pause = (ms: number, signal?: AbortSignal): Promise<void> =>
  sleep(ms, signal).catch(() => {});

export class Rest {
  private readonly token: string;
  private readonly fetchFn: typeof fetch;

  constructor(token: string, fetchFn: typeof fetch = fetch) {
    this.token = token;
    this.fetchFn = fetchFn;
  }

  /**
   * The JSON `path` answers (`undefined` for an empty reply). A 429 waits `retry_after`
   * and tries once more. OSError says why it failed, in Discord's words when it answered.
   */
  async call(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<Json | undefined> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchFn(`${API}${path}`, {
          method,
          body: body === undefined ? undefined : JSON.stringify(body),
          headers: {
            Authorization: `Bot ${this.token}`,
            "User-Agent": "DiscordBot (luxebots, 1.0)",
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          signal: signal ?? AbortSignal.timeout(30_000),
        });
      } catch (e) {
        throw new OSError(`Discord unreachable: ${reason(e)}`);
      }
      const text = await res.text().catch(() => "");
      let json: { message?: string; retry_after?: number } = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        json = {};
      }
      if (res.status === 429 && attempt === 0) {
        await sleep((json.retry_after ?? 1) * 1000, signal);
        continue;
      }
      if (!res.ok) throw new OSError(`Discord answered ${res.status} ${json.message ?? ""}`.trim());
      return text ? json : undefined;
    }
  }

  /** The bytes at `url` (an attachment of the CDN, which wants no token); reading stops, with an error, past `limit` bytes. */
  async download(
    url: string,
    signal?: AbortSignal,
    limit = Number.POSITIVE_INFINITY,
  ): Promise<Uint8Array> {
    try {
      const res = await this.fetchFn(url, { signal: signal ?? AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(res.statusText);
      const parts: Uint8Array[] = [];
      let size = 0;
      for await (const part of (res.body ?? []) as AsyncIterable<Uint8Array>) {
        size += part.byteLength;
        if (size > limit) throw new Error(`more than ${limit} bytes`);
        parts.push(part);
      }
      const all = Buffer.concat(parts);
      return new Uint8Array(all.buffer, all.byteOffset, all.length);
    } catch (e) {
      throw new OSError(`Discord file not downloaded: ${reason(e)}`);
    }
  }
}

/** The part of WebSocket the Gateway uses; tests pass a fake. */
export interface WebSocketLike {
  send(data: string): void;
  close(code?: number): void;
  addEventListener(type: "message", fn: (e: { data: unknown }) => void): void;
  addEventListener(type: "close", fn: (e: { code: number }) => void): void;
  addEventListener(type: "error", fn: (e: unknown) => void): void;
}

/** Timing knobs: Discord's own by default; tests make them short. */
export interface GatewayTiming {
  /** Heartbeat period in ms in place of Discord's. */
  interval?: number;
  /** First wait in ms before a reconnect (doubles up to 30 s). */
  backoff?: number;
  /** Base ms of the 1-5x wait before identifying again after an invalid session. */
  invalidMs?: number;
}

/** A frame from Discord: `op` says what it is. */
interface Frame {
  op: number;
  t?: string;
  s?: number | null;
  d: Json;
}

export class Gateway {
  private failure = "";
  private readonly token: string;
  private readonly intents: number;
  private readonly onEvent: (type: string, data: Json) => void | Promise<void>;
  private readonly socket: (url: string) => WebSocketLike;
  private readonly interval?: number;
  private readonly backoff: number;
  private readonly invalidMs: number;
  private period = 41_250;
  private sessionId = "";
  private resumeUrl = "";
  private seq: number | null = null;
  private failures = 0;
  private queue: Promise<void> = Promise.resolve(); // events reach onEvent one at a time, in order
  private invalid = false;

  constructor(
    token: string,
    intents: number,
    onEvent: (type: string, data: Json) => void | Promise<void>,
    socket: (url: string) => WebSocketLike = (url) => new WebSocket(url) as WebSocketLike,
    timing: GatewayTiming = {},
  ) {
    this.token = token;
    this.intents = intents;
    this.onEvent = onEvent;
    this.socket = socket;
    this.interval = timing.interval;
    this.backoff = timing.backoff ?? 1000;
    this.invalidMs = timing.invalidMs ?? 1000;
  }

  /** Why the Gateway is not connected: a wrong token (it stopped for good) or a drop it retries; "" while it runs. */
  get error(): string {
    return this.failure;
  }

  /** Connects and stays connected until `signal` aborts or Discord refuses the token. */
  async run(signal: AbortSignal): Promise<void> {
    this.failure = "";
    while (!signal.aborted) {
      const url =
        this.sessionId && this.resumeUrl ? `${this.resumeUrl}/?v=10&encoding=json` : GATEWAY;
      const code = await this.session(url, signal);
      if (signal.aborted) return;
      if (FATAL.has(code)) {
        this.failure = `Discord closed the connection with ${code}`;
        return;
      }
      // run only returns for good on abort or a fatal code, so a text here means "trying again"
      this.failure = `closed ${code}, reconnecting`; // 1006 when Discord could not be reached
      if (NOT_RESUMABLE.has(code)) this.forget();
      if (this.invalid) {
        this.invalid = false; // Discord asks for 1-5 s before identifying again
        await pause(this.invalidMs + Math.random() * 4 * this.invalidMs, signal);
      }
      await pause(Math.min(this.backoff * 2 ** this.failures, 30_000), signal);
      this.failures++;
    }
  }

  private forget(): void {
    this.sessionId = "";
    this.resumeUrl = "";
    this.seq = null;
  }

  /** One connection; resolves with its close code. */
  private session(url: string, signal: AbortSignal): Promise<number> {
    return new Promise((resolve) => {
      const ws = this.socket(url);
      let beat: ReturnType<typeof setTimeout> | undefined;
      let acked = true;
      const end = (code: number) => {
        clearTimeout(beat);
        signal.removeEventListener("abort", onAbort);
        resolve(code);
      };
      const onAbort = () => {
        ws.close(1000);
        end(1000);
      };
      const send = (op: number, d: unknown) => ws.send(JSON.stringify({ op, d }));
      const heartbeat = () => {
        if (!acked) {
          ws.close(4000); // no ACK: the link is dead, reconnect (and resume)
          return end(4000);
        }
        acked = false;
        send(1, this.seq);
        beat = setTimeout(heartbeat, this.interval ?? this.period);
      };
      signal.addEventListener("abort", onAbort);
      ws.addEventListener("close", (e) => end(e.code));
      ws.addEventListener("error", () => {});
      ws.addEventListener("message", (e) => {
        let p: Frame;
        try {
          p = JSON.parse(String(e.data));
        } catch {
          ws.close(4000); // a frame we cannot read: reconnect (and resume)
          return end(4000);
        }
        this.frame(p, ws, end, send, {
          hello: () => {
            beat = setTimeout(heartbeat, (this.interval ?? this.period) * Math.random());
          },
          ack: () => {
            acked = true;
          },
        });
      });
    });
  }

  /** One frame from Discord; `on` is what the connection does for hello and for a heartbeat ACK. */
  private frame(
    p: Frame,
    ws: WebSocketLike,
    end: (code: number) => void,
    send: (op: number, d: unknown) => void,
    on: { hello: () => void; ack: () => void },
  ): void {
    if (typeof p.s === "number") this.seq = p.s;
    switch (p.op) {
      case 10:
        this.period = p.d.heartbeat_interval as number;
        on.hello();
        this.hello(send);
        break;
      case 11:
        on.ack();
        break;
      case 1:
        send(1, this.seq);
        break;
      case 7:
        ws.close(4000);
        end(4000);
        break;
      case 9:
        if (!p.d) {
          this.forget();
          this.invalid = true;
        }
        ws.close(4000);
        end(4000);
        break;
      case 0:
        this.dispatch(p.t as string, p.d);
        break;
    }
  }

  /** Discord said hello: resume the session when there is one, else identify. */
  private hello(send: (op: number, d: unknown) => void): void {
    if (this.sessionId) {
      send(6, { token: this.token, session_id: this.sessionId, seq: this.seq });
    } else {
      send(2, {
        token: this.token,
        intents: this.intents,
        properties: { os: process.platform, browser: "luxebots", device: "luxebots" },
      });
    }
  }

  /** An event: READY and RESUMED mean connected; every event reaches `onEvent`. */
  private dispatch(t: string, d: Json): void {
    if (t === "READY") {
      this.sessionId = d.session_id as string;
      this.resumeUrl = d.resume_gateway_url as string;
    }
    if (t === "READY" || t === "RESUMED") {
      this.failures = 0;
      this.failure = ""; // connected again
    }
    this.queue = this.queue.then(() => this.onEvent(t, d)).catch(() => {}); // a handler's failure must not drop the connection
  }
}
