import type {
  ChannelMessage,
  ChatListing,
  FeatureSummary,
  ForkBody,
  QueueView,
  SlipMessage,
  SlipsBody,
  StatusBody,
  StopBody,
} from "../../core/wire.ts";
import { sleep } from "../../std/aio.ts";
import { PROJECT_HEADER } from "../http.ts";

const TERMINAL_CONTROLS = /[^\P{Cc}\t\n]/gu;
const STATUS_TIMEOUT_MS = 3000;
const RETRY_MS = 500;
const RETRY_GROWTH_LIMIT = 16;

export function parseServer(json: string): unknown {
  return JSON.parse(json, (_key: string, value: unknown): unknown =>
    typeof value === "string" ? value.replace(TERMINAL_CONTROLS, "") : value,
  );
}

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface SendOptions {
  id: string;
  kind: "steer" | "follow_up";
  model?: string;
  effort?: string;
}

export interface SlipReply {
  approved: boolean;
  reason?: string;
  scope?: "once" | "chat";
}

export interface ExportOptions {
  format: string;
  raw: boolean;
}

export interface ExportedFile {
  name: string;
  body: string;
}

export interface StreamListeners {
  onMessage: (message: ChannelMessage) => void;
  onUp: (again: boolean) => void;
  onDown?: () => void;
}

export interface LiveStream {
  readonly ready: Promise<void>;
  close(): void;
}

interface ClientOptions {
  retryMs?: number;
  key?: string;
}

function ignore(): void {}

function dataOf(block: string): string | null {
  const data: string[] = block
    .split(/\r?\n/)
    .filter((line: string): boolean => line.startsWith("data:"))
    .map((line: string): string => line.slice("data:".length).replace(/^ /, ""));
  return data.length > 0 ? data.join("\n") : null;
}

async function* sseData(body: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  const blankLine: RegExp = /\r?\n\r?\n/g;
  let buffer: string = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let start: number = 0;
    blankLine.lastIndex = 0;
    for (let end = blankLine.exec(buffer); end !== null; end = blankLine.exec(buffer)) {
      const data: string | null = dataOf(buffer.slice(start, end.index));
      start = blankLine.lastIndex;
      if (data !== null) yield data;
    }
    buffer = buffer.slice(start);
  }
}

function parsedReply(text: string): unknown {
  try {
    return parseServer(text);
  } catch {
    return null;
  }
}

function errorOf(body: unknown, status: number): ApiError {
  const error: unknown =
    typeof body === "object" && body !== null && "error" in body ? body.error : undefined;
  return new ApiError(status, typeof error === "string" ? error : `HTTP ${status}`);
}

function isRefusal(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

export class Client {
  readonly url: string;
  readonly repo: string;
  private readonly retryMs: number;
  private readonly key: string | null;

  constructor(url: string, repo: string, { retryMs = RETRY_MS, key }: ClientOptions = {}) {
    this.url = url;
    this.repo = repo;
    this.retryMs = retryMs;
    this.key = key ?? null;
  }

  private headers(): Record<string, string> {
    const naming: Record<string, string> = { [PROJECT_HEADER]: encodeURIComponent(this.repo) };
    return this.key === null ? naming : { ...naming, authorization: `Bearer ${this.key}` };
  }

  private async parseReply<Body>(response: Response): Promise<Body> {
    const body: unknown = parsedReply(await response.text());
    if (!response.ok) throw errorOf(body, response.status);
    return body as Body;
  }

  async get<Body>(route: string): Promise<Body> {
    const response: Response = await fetch(this.url + route, { headers: this.headers() });
    return this.parseReply<Body>(response);
  }

  async post<Body>(route: string, body: unknown): Promise<Body> {
    const response: Response = await fetch(this.url + route, {
      method: "POST",
      headers: { ...this.headers(), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return this.parseReply<Body>(response);
  }

  async status(): Promise<StatusBody> {
    const response: Response = await fetch(`${this.url}/api/status`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
    });
    return this.parseReply<StatusBody>(response);
  }

  async say(chat: string, text: string, options: SendOptions): Promise<void> {
    await this.post("/api/lobby", { chat, text, ...options });
  }

  async export(chat: string, { format, raw }: ExportOptions): Promise<ExportedFile> {
    const query: string = `channel=${encodeURIComponent(chat)}&format=${format}&raw=${raw ? 1 : 0}`;
    const response: Response = await fetch(`${this.url}/api/export?${query}`, {
      headers: this.headers(),
    });
    if (!response.ok) return this.parseReply<ExportedFile>(response);
    const disposition: string = response.headers.get("content-disposition") ?? "";
    const named: string | undefined = /filename="([^"]+)"/.exec(disposition)?.[1];
    return {
      name: (named ?? `luxebots-export.${format}`).replace(/[^\w.-]/g, "_"),
      body: await response.text(),
    };
  }

  stop(chat: string): Promise<StopBody> {
    return this.post("/api/lobby/stop", { chat });
  }

  async slips(): Promise<SlipMessage[]> {
    return (await this.get<SlipsBody>("/api/slips")).slips;
  }

  answer(channel: string, key: string, reply: SlipReply): Promise<{ note: string }> {
    return this.post("/api/slips/answer", { channel, key, ...reply });
  }

  chats(): Promise<ChatListing[]> {
    return this.get("/api/chats");
  }

  fork(channel: string, message: number): Promise<ForkBody> {
    return this.post("/api/chats/fork", { channel, message });
  }

  log(channel: string): Promise<ChannelMessage[]> {
    return this.get(`/api/log?channel=${encodeURIComponent(channel)}`);
  }

  files(query: string): Promise<string[]> {
    return this.get(`/api/files?q=${encodeURIComponent(query)}`);
  }

  features(): Promise<FeatureSummary[]> {
    return this.get("/api/features");
  }

  queues(): Promise<Record<string, QueueView>> {
    return this.get("/api/queues");
  }

  async next(chat: string): Promise<void> {
    await this.post("/api/queue/next", { chat });
  }

  stream(listeners: StreamListeners): LiveStream {
    const stop: AbortController = new AbortController();
    const first: PromiseWithResolvers<void> = Promise.withResolvers<void>();
    first.promise.catch(ignore);
    void this.follow(listeners, { signal: stop.signal, first });
    return { ready: first.promise, close: (): void => stop.abort() };
  }

  private async openStream(signal: AbortSignal): Promise<AsyncIterable<Uint8Array>> {
    const response: Response = await fetch(`${this.url}/api/stream`, {
      headers: this.headers(),
      signal,
    });
    if (response.ok && response.body !== null) return response.body;
    await this.parseReply(response);
    throw new ApiError(response.status, `HTTP ${response.status}`);
  }

  private async follow(
    { onMessage, onUp, onDown = ignore }: StreamListeners,
    { signal, first }: { signal: AbortSignal; first: PromiseWithResolvers<void> },
  ): Promise<void> {
    let wasUp: boolean = false;
    let isLost: boolean = false;
    let waitMs: number = this.retryMs;
    while (!signal.aborted) {
      try {
        const body: AsyncIterable<Uint8Array> = await this.openStream(signal);
        waitMs = this.retryMs;
        first.resolve();
        onUp(wasUp);
        wasUp = true;
        isLost = false;
        for await (const data of sseData(body)) onMessage(parseServer(data) as ChannelMessage);
      } catch (error) {
        if (signal.aborted) return;
        if (!wasUp && isRefusal(error)) {
          first.reject(error);
          return;
        }
      }
      if (wasUp && !isLost) {
        isLost = true;
        onDown();
      }
      await sleep(waitMs, signal).catch(ignore);
      waitMs = Math.min(waitMs * 2, this.retryMs * RETRY_GROWTH_LIMIT);
    }
  }
}
