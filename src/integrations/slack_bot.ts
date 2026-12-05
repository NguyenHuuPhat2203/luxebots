/**
 * Slack as a chat transport: the Web API over fetch and Socket Mode over the platform WebSocket
 * (no public URL needed). Two secrets: the bot token (`xoxb-`, whoever holds it is the bot) and
 * the app-level token (`xapp-`, opens the socket): neither is ever in an error.
 */
import { sleep } from "../std/aio.ts";
import { errorText, isOSError, type Json, OSError, reason } from "../std/compat.ts";

const API = "https://slack.com/api/";
const FILES_ORIGIN = "https://files.slack.com"; // the only origin the bot token is sent to when downloading
const HOOKS_ORIGIN = "https://hooks.slack.com"; // where a command's `response_url` points
export const LIMIT = 3500; // characters per message (a markdown block takes 12 000)

function hasOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

// the token or the app is wrong: opening the socket again cannot help
const FATAL = new Set(["invalid_auth", "not_authed", "account_inactive", "token_revoked"]);
// the methods that read: Slack takes only form fields for them, the others take JSON
const FORM = new Set([
  "auth.test",
  "apps.connections.open",
  "bots.info",
  "users.info",
  "conversations.replies",
]);

/** Waits `ms`; returns early when `signal` aborts. */
const pause = (ms: number, signal?: AbortSignal): Promise<void> =>
  sleep(ms, signal).catch(() => {});

/** Slack said `ok: false`: `code` is its `error` (`invalid_auth`, `channel_not_found`). */
export class SlackError extends OSError {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export class Web {
  private readonly token: string;
  private readonly fetchFn: typeof fetch;

  constructor(token: string, fetchFn: typeof fetch = fetch) {
    this.token = token;
    this.fetchFn = fetchFn;
  }

  /**
   * What `method` answers. An `ok: false` is thrown, a 429 waits `Retry-After` and tries once
   * more. OSError says why it failed, in Slack's words when it answered.
   */
  async call(method: string, params: Json = {}, signal?: AbortSignal): Promise<Json> {
    const form = FORM.has(method);
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchFn(`${API}${method}`, {
          method: "POST",
          body: form
            ? new URLSearchParams(
                Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
              ).toString()
            : JSON.stringify(params),
          headers: {
            Authorization: `Bearer ${this.token}`,
            "Content-Type": form
              ? "application/x-www-form-urlencoded"
              : "application/json; charset=utf-8",
          },
          signal: signal ?? AbortSignal.timeout(30_000),
        });
      } catch (e) {
        throw new OSError(`Slack unreachable: ${reason(e)}`);
      }
      const text = await res.text().catch(() => "");
      let json: Json = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        json = {};
      }
      if (res.status === 429 && attempt === 0) {
        const header = res.headers.get("Retry-After");
        const after = header === null ? Number.NaN : Number(header);
        await sleep((Number.isNaN(after) || after < 0 ? 1 : after) * 1000, signal);
        continue;
      }
      if (!res.ok) {
        throw new SlackError(
          String(json.error ?? res.status),
          `Slack answered ${res.status} ${json.error ?? ""}`.trim(),
        );
      }
      if (json.ok !== true) {
        const code = String(json.error ?? "unknown_error");
        const more = (json.response_metadata as { messages?: string[] } | undefined)?.messages;
        throw new SlackError(
          code,
          `Slack answered ${code}${more?.length ? ` (${more.join("; ")})` : ""}`,
        );
      }
      return json;
    }
  }

  /** The bytes of a file of Slack (`url_private_download`), which wants the bot token; reading stops past `limit` bytes. */
  async download(
    url: string,
    signal?: AbortSignal,
    limit = Number.POSITIVE_INFINITY,
  ): Promise<Uint8Array> {
    if (!hasOrigin(url, FILES_ORIGIN))
      throw new OSError("Slack file not downloaded: not a Slack file url");
    try {
      const res = await this.fetchFn(url, {
        headers: { Authorization: `Bearer ${this.token}` },
        signal: signal ?? AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(res.statusText);
      // a wrong token or a missing scope gets Slack's sign-in page, not an error code
      if (res.headers.get("Content-Type")?.startsWith("text/html")) {
        await res.body?.cancel().catch(() => {});
        throw new Error("Slack asked for a sign-in (is the files:read scope granted?)");
      }
      const parts: Uint8Array[] = [];
      let size = 0;
      const reader = res.body?.getReader();
      if (reader) {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > limit) {
              await reader.cancel().catch(() => {});
              throw new Error(`more than ${limit} bytes`);
            }
            parts.push(value);
          }
        } finally {
          reader.releaseLock();
        }
      }
      const all = Buffer.concat(parts);
      return new Uint8Array(all.buffer, all.byteOffset, all.length);
    } catch (e) {
      throw new OSError(`Slack file not downloaded: ${reason(e)}`);
    }
  }

  /**
   * A private (or public) answer to a slash command, through its `response_url`: that works
   * where the bot is not a member. The url carries its own authority: no token is sent, and it
   * stays out of every error.
   */
  async respond(url: string, body: Json, signal?: AbortSignal): Promise<void> {
    if (!hasOrigin(url, HOOKS_ORIGIN))
      throw new OSError("Slack answer not sent: not a Slack response url");
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json; charset=utf-8" },
        signal: signal ?? AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw new OSError(`Slack unreachable: ${reason(e)}`);
    }
    if (!res.ok) {
      const said = (await res.text().catch(() => "")).trim().slice(0, 100);
      throw new OSError(`Slack answered ${res.status} ${said}`.trim());
    }
  }
}

/** The part of WebSocket the socket uses; tests pass a fake. */
export interface WebSocketLike {
  send(data: string): void;
  close(code?: number): void;
  addEventListener(type: "message", fn: (e: { data: unknown }) => void): void;
  addEventListener(type: "close", fn: (e: { code: number }) => void): void;
  addEventListener(type: "error", fn: (e: unknown) => void): void;
}

/** Timing knobs: Slack's own by default; tests make them short. */
export interface SocketTiming {
  /** First wait in ms before a reconnect (doubles up to 30 s). */
  backoff?: number;
}

/** A frame from Slack: `hello`, `disconnect`, or an envelope to answer. */
interface Frame {
  type: string;
  envelope_id?: string;
  payload?: Json;
  accepts_response_payload?: boolean;
  reason?: string; // of a `disconnect`: warning, refresh_requested, link_disabled
}

/**
 * What a handler of an envelope returns at once: the answer the ack carries (a slash command's
 * private reply, a modal's field errors), or nothing. It does no slow work itself: Slack waits 3 s.
 */
export type Reply = Json | undefined;

export class Socket {
  private failure = "";
  private readonly web: Web;
  private readonly onEvent: (type: string, payload: Json) => Reply;
  private readonly socket: (url: string) => WebSocketLike;
  private readonly backoff: number;

  constructor(
    appToken: string,
    onEvent: (type: string, payload: Json) => Reply,
    socket: (url: string) => WebSocketLike = (url) => new WebSocket(url) as WebSocketLike,
    timing: SocketTiming = {},
    fetchFn: typeof fetch = fetch,
  ) {
    this.web = new Web(appToken, fetchFn);
    this.onEvent = onEvent;
    this.socket = socket;
    this.backoff = timing.backoff ?? 1000;
  }

  /** Why the socket is not connected: a wrong token (it stopped for good) or a drop it retries; "" while it runs. */
  get error(): string {
    return this.failure;
  }

  /** Connects and stays connected until `signal` aborts or Slack refuses the app-level token. */
  async run(signal: AbortSignal): Promise<void> {
    this.failure = "";
    let failures = 0;
    while (!signal.aborted) {
      let url: string;
      try {
        url = (await this.web.call("apps.connections.open", {}, signal)).url as string;
      } catch (e) {
        if (signal.aborted) return;
        if (!isOSError(e)) throw e;
        if (e instanceof SlackError && FATAL.has(e.code)) {
          this.failure = errorText(e);
          return;
        }
        this.failure = `${errorText(e)}, retrying`;
        await pause(Math.min(this.backoff * 2 ** failures++, 30_000), signal);
        continue;
      }
      const { code, hello, asked, why } = await this.session(url, signal);
      if (signal.aborted) return;
      if (why === "link_disabled") {
        // Slack turned Socket Mode off for the app: a new url would be refused too
        this.failure = "Slack closed the link: Socket Mode is off for the app";
        return;
      }
      if (hello) failures = 0;
      if (asked) continue; // Slack rotates its connections: a new url at once
      this.failure = `closed ${code}, reconnecting`; // 1006 when Slack could not be reached
      await pause(Math.min(this.backoff * 2 ** failures++, 30_000), signal);
    }
  }

  /** One connection; resolves when it closes, with its close code, whether Slack said hello, whether it asked to be replaced and why. */
  private session(
    url: string,
    signal: AbortSignal,
  ): Promise<{ code: number; hello: boolean; asked: boolean; why: string }> {
    const { promise, resolve } = Promise.withResolvers<{
      code: number;
      hello: boolean;
      asked: boolean;
      why: string;
    }>();
    const ws = this.socket(url);
    let hello = false;
    const end = (code: number, asked = false, why = "") => {
      signal.removeEventListener("abort", onAbort);
      resolve({ code, hello, asked, why });
    };
    const onAbort = () => {
      ws.close(1000);
      end(1000);
    };
    signal.addEventListener("abort", onAbort);
    ws.addEventListener("close", (e) => end(e.code));
    ws.addEventListener("error", () => {});
    ws.addEventListener("message", (e) => {
      let f: Frame;
      try {
        f = JSON.parse(String(e.data));
      } catch {
        ws.close(4000); // a frame we cannot read: reconnect
        return end(4000);
      }
      if (f.type === "hello") {
        hello = true;
        this.failure = ""; // connected
      } else if (f.type === "disconnect") {
        // warning and refresh_requested end in a new connection; link_disabled ends the socket
        ws.close(1000);
        end(1000, true, f.reason ?? "");
      } else if (f.envelope_id) {
        ws.send(JSON.stringify({ envelope_id: f.envelope_id, payload: this.reply(f) }));
      }
    });
    return promise;
  }

  /** The handler's answer for an envelope that takes one; a handler's failure still gets its ack. */
  private reply(f: Frame): Reply {
    try {
      const reply = this.onEvent(f.type, f.payload ?? {});
      return f.accepts_response_payload ? reply : undefined;
    } catch {
      return undefined;
    }
  }
}
