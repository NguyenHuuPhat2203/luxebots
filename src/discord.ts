/**
 * Discord as a chat transport: REST calls over fetch, the Gateway (heartbeat, identify,
 * resume) over the platform WebSocket, and the cut of a reply into 2000-character
 * messages. The token is the secret (whoever holds it is the bot): it stays out of every error.
 */
import { OSError } from "./compat.ts";

export const API = "https://discord.com/api/v10";
export const GATEWAY = "wss://gateway.discord.gg/?v=10&encoding=json";
export const DIRECT_MESSAGES = 1 << 12;
export const LIMIT = 2000; // characters per message

const FATAL = new Set([4004, 4010, 4011, 4012, 4013, 4014]); // the token or the request is wrong: retrying cannot help
const NOT_RESUMABLE = new Set([4007, 4009]);

/** Why a network call failed, without the URL. */
function reason(e: unknown): string {
  return (e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message;
}

/** Waits `ms`; returns early when `signal` aborts. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });
}

export class Rest {
  private token: string;
  private fetchFn: typeof fetch;

  constructor(token: string, fetchFn: typeof fetch = fetch) {
    this.token = token;
    this.fetchFn = fetchFn;
  }

  /**
   * The JSON `path` answers (`undefined` for an empty reply). A 429 waits `retry_after`
   * and tries once more. OSError says why it failed, in Discord's words when it answered.
   */
  // biome-ignore lint/suspicious/noExplicitAny: the reply is whatever the endpoint returns
  async call(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<any> {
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

  /** The bytes at `url` (an attachment of the CDN, which wants no token). */
  async download(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    try {
      const res = await this.fetchFn(url, { signal: signal ?? AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(res.statusText);
      return new Uint8Array(await res.arrayBuffer());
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

export class Gateway {
  /** Why the Gateway is not connected: a wrong token (it stopped for good) or a drop it retries; "" while it runs. */
  error = "";
  /** Heartbeat period in ms in place of Discord's; for tests. */
  interval?: number;
  /** First wait in ms before a reconnect (doubles up to 30 s); for tests. */
  backoff = 1000;
  /** Base ms of the 1-5x wait before identifying again after an invalid session; for tests. */
  invalidMs = 1000;
  private token: string;
  private intents: number;
  // biome-ignore lint/suspicious/noExplicitAny: an event's data is whatever its type carries
  private onEvent: (type: string, data: any) => void | Promise<void>;
  private socket: (url: string) => WebSocketLike;
  private sessionId = "";
  private resumeUrl = "";
  private seq: number | null = null;
  private failures = 0;
  private queue: Promise<void> = Promise.resolve(); // events reach onEvent one at a time, in order
  private invalid = false;

  constructor(
    token: string,
    intents: number,
    // biome-ignore lint/suspicious/noExplicitAny: an event's data is whatever its type carries
    onEvent: (type: string, data: any) => void | Promise<void>,
    socket: (url: string) => WebSocketLike = (url) => new WebSocket(url) as WebSocketLike,
  ) {
    this.token = token;
    this.intents = intents;
    this.onEvent = onEvent;
    this.socket = socket;
  }

  /** Connects and stays connected until `signal` aborts or Discord refuses the token. */
  async run(signal: AbortSignal): Promise<void> {
    this.error = "";
    while (!signal.aborted) {
      const url =
        this.sessionId && this.resumeUrl ? `${this.resumeUrl}/?v=10&encoding=json` : GATEWAY;
      const code = await this.session(url, signal);
      if (signal.aborted) return;
      if (FATAL.has(code)) {
        this.error = `Discord closed the connection with ${code}`;
        return;
      }
      // run only returns for good on abort or a fatal code, so a text here means "trying again"
      this.error = code === 0 ? "unreachable, reconnecting" : `closed ${code}, reconnecting`;
      if (NOT_RESUMABLE.has(code)) this.forget();
      if (this.invalid) {
        this.invalid = false; // Discord asks for 1-5 s before identifying again
        await sleep(this.invalidMs + Math.random() * 4 * this.invalidMs, signal);
      }
      await sleep(Math.min(this.backoff * 2 ** this.failures, 30_000), signal);
      this.failures++;
    }
  }

  private forget(): void {
    this.sessionId = "";
    this.resumeUrl = "";
    this.seq = null;
  }

  /** One connection; resolves with its close code (0 when it never opened). */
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
        let p: {
          op: number;
          t?: string;
          s?: number | null;
          // biome-ignore lint/suspicious/noExplicitAny: payload shape depends on the opcode
          d: any;
        };
        try {
          p = JSON.parse(String(e.data));
        } catch {
          ws.close(4000); // a frame we cannot read: reconnect (and resume)
          return end(4000);
        }
        if (typeof p.s === "number") this.seq = p.s;
        switch (p.op) {
          case 10: {
            this.period = p.d.heartbeat_interval;
            beat = setTimeout(heartbeat, (this.interval ?? this.period) * Math.random());
            if (this.sessionId) {
              send(6, { token: this.token, session_id: this.sessionId, seq: this.seq });
            } else {
              send(2, {
                token: this.token,
                intents: this.intents,
                properties: { os: process.platform, browser: "luxebots", device: "luxebots" },
              });
            }
            break;
          }
          case 11:
            acked = true;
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
            if (p.t === "READY") {
              this.sessionId = p.d.session_id;
              this.resumeUrl = p.d.resume_gateway_url;
            }
            if (p.t === "READY" || p.t === "RESUMED") {
              this.failures = 0;
              this.error = ""; // connected again
            }
            this.queue = this.queue.then(() => this.onEvent(p.t as string, p.d)).catch(() => {}); // a handler's failure must not drop the connection
            break;
        }
      });
    });
  }

  private period = 41_250;
}

/**
 * `text` in messages of at most `limit` characters, cut at a line end when one is near.
 * ponytail: a cut inside a code block shows its fences as text; split by block if it shows.
 */
export function pieces(text: string, limit = LIMIT): string[] {
  const out: string[] = [];
  while (text.length > limit) {
    let cut = text.lastIndexOf("\n", limit - 1);
    if (cut < Math.floor(limit / 2)) cut = -1;
    cut = cut > 0 ? cut + 1 : limit;
    if (cut === limit && /[\ud800-\udbff]/.test(text[cut - 1])) cut--; // not inside a surrogate pair
    out.push(text.slice(0, cut));
    text = text.slice(cut);
  }
  return text.trim().length > 0 ? [...out, text] : out;
}
