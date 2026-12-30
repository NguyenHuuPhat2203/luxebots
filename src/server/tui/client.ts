/**
 * The terminal chat's side of the HTTP API the web UI uses: every call names the folder the chat
 * works in, and the live stream reconnects by itself and says so when it is lost and each time
 * it is up again, so the chat can read again what it may have missed.
 */
import { setTimeout as sleep } from "node:timers/promises";
import type {
  ChannelMessage,
  Chat,
  FeatureSummary,
  ForkBody,
  QueueView,
  SlipMessage,
  SlipsBody,
  StatusBody,
  StopBody,
} from "../../core/wire.ts";
import { PROJECT_HEADER } from "../http.ts";

/** The controls a terminal acts on (C0 and C1) but a line break and a tab. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the controls are what it removes
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/**
 * JSON from the server, every text in it without the control characters of a terminal: a text a
 * model or a command wrote (a failed call's output, prose, a slip, a chat's name) could carry an
 * escape sequence that writes the clipboard, wipes lines or hides a link's target. This is the one
 * place the terminal chat's input passes, so nothing it prints has one the chat did not write.
 */
export function parseServer(json: string): unknown {
  return JSON.parse(json, (_key, v) => (typeof v === "string" ? v.replace(CONTROLS, "") : v));
}

/** The server answered, with what went wrong: its `error`, else its status. */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** What a human may add to a message (`POST /api/lobby`). */
export interface Sending {
  id: string;
  kind: "steer" | "follow_up";
  model?: string;
  effort?: string;
}

/** The answer to a slip (`POST /api/slips/answer`). */
export interface Answer {
  approved: boolean;
  reason?: string;
  scope?: "once" | "chat";
}

/** The messages a `Client.stream` call hands over, until `close`. */
export interface Stream {
  /** Resolves when the stream is up for the first time. */
  readonly ready: Promise<void>;
  close(): void;
}

/** Every `data:` payload of a server-sent stream, as it arrives. */
async function* events(body: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let m = /\r?\n\r?\n/.exec(buffer); m !== null; m = /\r?\n\r?\n/.exec(buffer)) {
      const block = buffer.slice(0, m.index);
      buffer = buffer.slice(m.index + m[0].length);
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).replace(/^ /, ""));
      if (data.length > 0) yield data.join("\n");
    }
  }
}

export class Client {
  readonly url: string;
  /** The folder the chat works in: the server builds (or finds) that project for every call. */
  readonly repo: string;
  private readonly retryMs: number;

  constructor(url: string, repo: string, retryMs = 500) {
    this.url = url;
    this.repo = repo;
    this.retryMs = retryMs;
  }

  private headers(json = false): Record<string, string> {
    return {
      [PROJECT_HEADER]: encodeURIComponent(this.repo),
      ...(json ? { "content-type": "application/json" } : {}),
    };
  }

  private async read<T>(res: Response): Promise<T> {
    const text = await res.text();
    let body: unknown = null;
    try {
      body = parseServer(text);
    } catch {} // not JSON: the status says it
    if (!res.ok) {
      const error = (body as { error?: unknown } | null)?.error;
      throw new ApiError(res.status, typeof error === "string" ? error : `HTTP ${res.status}`);
    }
    return body as T;
  }

  get<T>(route: string): Promise<T> {
    return fetch(this.url + route, { headers: this.headers() }).then((r) => this.read<T>(r));
  }

  post<T>(route: string, body: unknown): Promise<T> {
    return fetch(this.url + route, {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify(body),
    }).then((r) => this.read<T>(r));
  }

  /** Who is there: the answer, or an error after 3 s (a port something holds without answering). */
  async status(): Promise<StatusBody> {
    const res = await fetch(`${this.url}/api/status`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(3000),
    });
    return this.read(res);
  }

  async say(chat: string, text: string, how: Sending): Promise<void> {
    await this.post("/api/lobby", { chat, text, ...how });
  }

  /** `GET /api/export`: the file the server makes of a chat, under the name it gives it (a bare file name). */
  async export(
    chat: string,
    format: string,
    raw: boolean,
  ): Promise<{ name: string; body: string }> {
    const query = `channel=${encodeURIComponent(chat)}&format=${format}&raw=${raw ? 1 : 0}`;
    const res = await fetch(`${this.url}/api/export?${query}`, { headers: this.headers() });
    if (!res.ok) return this.read(res); // throws the server's reason
    const named = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1];
    return {
      name: (named ?? `luxebots-export.${format}`).replace(/[^\w.-]/g, "_"),
      body: await res.text(),
    };
  }

  stop(chat: string): Promise<StopBody> {
    return this.post("/api/lobby/stop", { chat });
  }

  async slips(): Promise<SlipMessage[]> {
    return (await this.get<SlipsBody>("/api/slips")).slips;
  }

  answer(channel: string, key: string, reply: Answer): Promise<{ note: string }> {
    return this.post("/api/slips/answer", { channel, key, ...reply });
  }

  chats(): Promise<Chat[]> {
    return this.get("/api/chats");
  }

  /** A new chat forked from the message at log row `message` of `channel` (`POST /api/chats/fork`). */
  fork(channel: string, message: number): Promise<ForkBody> {
    return this.post("/api/chats/fork", { channel, message });
  }

  log(channel: string): Promise<ChannelMessage[]> {
    return this.get(`/api/log?channel=${encodeURIComponent(channel)}`);
  }

  files(q: string): Promise<string[]> {
    return this.get(`/api/files?q=${encodeURIComponent(q)}`);
  }

  /** The project's features, with the chat each answers to. */
  features(): Promise<FeatureSummary[]> {
    return this.get("/api/features");
  }

  /** The follow-up queue of every chat that has cards. */
  queues(): Promise<Record<string, QueueView>> {
    return this.get("/api/queues");
  }

  /** Send next: the chat's paused queue runs again. */
  async next(chat: string): Promise<void> {
    await this.post("/api/queue/next", { chat });
  }

  /**
   * The project's live messages. When the connection drops it is made again (the wait grows
   * to 16 times `retryMs`), and `up` is called each time the stream is up (`again`: not the
   * first time), before any message of it: what was missed in between is for the caller to
   * read again. `down` is called once when an up stream is lost, however long the retrying
   * takes. A 4xx at the first connect is no network trouble: `ready` rejects with why.
   */
  stream(
    onMsg: (msg: ChannelMessage) => void,
    up: (again: boolean) => void,
    down: () => void = () => {},
  ): Stream {
    const stop = new AbortController();
    const first = Promise.withResolvers<void>();
    first.promise.catch(() => undefined); // a caller that never awaits it is not told off
    const run = async (): Promise<void> => {
      let seen = false;
      let lost = false; // `down` was called for the drop that is going on
      let wait = this.retryMs;
      while (!stop.signal.aborted) {
        try {
          const res = await fetch(`${this.url}/api/stream`, {
            headers: this.headers(),
            signal: stop.signal,
          });
          if (!res.ok || res.body === null) {
            const refused = await this.read(res).then(
              () => new ApiError(res.status, `HTTP ${res.status}`),
              (e: unknown) => e,
            );
            if (!seen && res.status >= 400 && res.status < 500) {
              first.reject(refused);
              return;
            }
            throw refused;
          }
          wait = this.retryMs;
          first.resolve();
          up(seen);
          seen = true;
          lost = false;
          for await (const data of events(res.body)) onMsg(parseServer(data) as ChannelMessage);
        } catch {
          if (stop.signal.aborted) return;
        }
        if (seen && !lost) {
          lost = true;
          down();
        }
        await sleep(wait, undefined, { signal: stop.signal }).catch(() => undefined);
        wait = Math.min(wait * 2, this.retryMs * 16);
      }
    };
    void run();
    return { ready: first.promise, close: () => stop.abort() };
  }
}
