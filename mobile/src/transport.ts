/**
 * Network boundary for the mobile PWA: `MachineTransport` port, `DirectTransport`,
 * `E2eTransport` (ECDH P-256 + AES-256-GCM encrypted RPC/blob/SSE), pairing helpers
 * (`parsePairingPayload`, `parsePairingLink`, `completePairing`), and `FakeMachineTransport`.
 */

import type {
  ChannelMsg,
  E2eEnvelope,
  E2eRpcRequest,
  E2eRpcResponse,
  E2eStreamFrame,
  E2eStreamOpen,
  PairingFinishBody,
  PairingFinishReply,
  PairingPayload,
} from "../../src/core/wire.ts";
import {
  b64uDecode,
  b64uEncode,
  DecryptError,
  deriveDeviceKeyBytes,
  E2eError,
  generateEcdhKeyPair,
  importAesKey,
  openEnvelope,
  openStreamFrame,
  ReplayError,
  sasCode,
  sealEnvelope,
} from "../../src/std/e2e.ts";
import type { Called } from "../../ui/src/api.ts";
import type { DeviceKey, KeyVault } from "./keystore.ts";
import { type Machine, normalizeMachineUrl } from "./machines.ts";

const NETWORK_ERROR = "The server did not answer.";
const REPO_HEADER = "x-luxebots-repo";
const PAIR_TOKEN_BYTES = 32;
const P256_RAW_PUBLIC_BYTES = 65;
const PAIRING_REQUIRED_ERROR = "Pairing required";
const DEVICE_REVOKED_ERROR = "Device revoked — pair again";
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export interface TransportRequest {
  readonly method: "GET" | "POST" | "DELETE";
  readonly path: string;
  readonly repo?: string;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
}

export interface StreamHandlers {
  readonly onMessage: (msg: ChannelMsg) => void;
  readonly onOpen?: () => void;
  readonly onError?: (err: string) => void;
}

export interface MachineTransport {
  readonly machine: Machine;
  request<T>(req: TransportRequest): Promise<Called<T>>;
  blob(path: string, repo?: string, signal?: AbortSignal): Promise<Called<Blob>>;
  stream(repo: string, handlers: StreamHandlers): () => void;
}

export interface DirectTransportOptions {
  readonly machine: Machine;
  readonly fetchFn?: typeof fetch;
  readonly token?: string;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message !== "" ? err.message : fallback;
}

async function readError(res: Response): Promise<{ ok: false; error: string; status: number }> {
  const body = await res.json().catch(() => undefined);
  const raw = (body as { error?: unknown } | undefined)?.error;
  return {
    ok: false,
    error: typeof raw === "string" && raw !== "" ? raw : `error ${res.status}`,
    status: res.status,
  };
}

/**
 * Decode an SSE byte stream incrementally in UTF-8 (`{ stream: true }`), splitting complete events
 * on `\r\n\r\n` or `\n\n`, ignoring `: comment` lines, and joining multi-line `data:` fields.
 */
export async function parseSseChunks(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onData: (payload: string) => void,
): Promise<void> {
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  const drain = (): void => {
    for (let match = /\r?\n\r?\n/.exec(buffer); match !== null; match = /\r?\n\r?\n/.exec(buffer)) {
      const block = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      const dataLines: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith(":")) continue;
        if (line === "data") {
          dataLines.push("");
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).replace(/^ /, ""));
        }
      }
      if (dataLines.length > 0) {
        onData(dataLines.join("\n"));
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (value !== undefined) {
      buffer += decoder.decode(value, { stream: !done });
      drain();
    }
    if (done) {
      buffer += decoder.decode();
      drain();
      return;
    }
  }
}

/** Direct HTTPS/loopback transport backed by `fetch` and streaming `ReadableStream` SSE. */
export class DirectTransport implements MachineTransport {
  readonly machine: Machine;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly token: string | undefined;

  constructor(options: DirectTransportOptions) {
    this.machine = options.machine;
    this.baseUrl = options.machine.url.replace(/\/+$/, "");
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.token = options.token;
  }

  async request<T>(req: TransportRequest): Promise<Called<T>> {
    try {
      const hasBody = req.body !== undefined;
      const fetchFn = this.fetchFn;
      const res = await fetchFn(this.buildUrl(req.path), {
        method: req.method,
        headers: this.buildHeaders({ repo: req.repo, json: hasBody }),
        ...(hasBody ? { body: JSON.stringify(req.body) } : {}),
        ...(req.signal ? { signal: req.signal } : {}),
      });
      if (res.ok) {
        const body = await res.json().catch(() => undefined);
        if (body !== undefined) return { ok: true, body: body as T };
        return { ok: false, error: `error ${res.status}`, status: res.status };
      }
      return await readError(res);
    } catch {
      return { ok: false, error: NETWORK_ERROR, status: 0 };
    }
  }

  async blob(path: string, repo?: string, signal?: AbortSignal): Promise<Called<Blob>> {
    try {
      const fetchFn = this.fetchFn;
      const res = await fetchFn(this.buildUrl(path), {
        method: "GET",
        headers: this.buildHeaders({ repo }),
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) return await readError(res);
      return { ok: true, body: await res.blob() };
    } catch {
      return { ok: false, error: NETWORK_ERROR, status: 0 };
    }
  }

  stream(repo: string, handlers: StreamHandlers): () => void {
    const controller = new AbortController();
    void this.runStream(repo, handlers, controller.signal);
    return () => controller.abort();
  }

  private async runStream(
    repo: string,
    handlers: StreamHandlers,
    signal: AbortSignal,
  ): Promise<void> {
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    const cancelReader = (): void => {
      void reader?.cancel().catch(() => undefined);
    };
    signal.addEventListener("abort", cancelReader, { once: true });

    try {
      const fetchFn = this.fetchFn;
      const res = await fetchFn(this.buildUrl("/api/stream"), {
        method: "GET",
        headers: this.buildHeaders({ repo, accept: "text/event-stream" }),
        signal,
      });
      if (signal.aborted) return;

      if (!res.ok) {
        const err = await readError(res);
        if (!signal.aborted) handlers.onError?.(err.error);
        return;
      }
      if (!res.body) {
        if (!signal.aborted) handlers.onError?.("Stream response has no body");
        return;
      }

      handlers.onOpen?.();
      if (signal.aborted) return;

      reader = res.body.getReader();
      await parseSseChunks(reader, (payload) => {
        if (signal.aborted) return;
        let msg: ChannelMsg;
        try {
          msg = JSON.parse(payload) as ChannelMsg;
        } catch (err) {
          handlers.onError?.(errorMessage(err, "Invalid SSE JSON payload"));
          return;
        }
        handlers.onMessage(msg);
      });
      if (!signal.aborted) {
        handlers.onError?.("Stream closed.");
      }
    } catch (err) {
      if (!signal.aborted) {
        handlers.onError?.(errorMessage(err, NETWORK_ERROR));
      }
    } finally {
      signal.removeEventListener("abort", cancelReader);
      reader?.releaseLock();
    }
  }

  private buildUrl(path: string): string {
    return `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  }

  private buildHeaders(opts: {
    readonly repo?: string;
    readonly json?: boolean;
    readonly accept?: string;
  }): Record<string, string> {
    const headers: Record<string, string> = {};
    if (opts.repo !== undefined) {
      // Percent-encode so Windows/Unicode folder names stay Latin-1 safe in fetch headers.
      headers[REPO_HEADER] = encodeURIComponent(opts.repo);
    }
    if (this.token) {
      headers.authorization = `Bearer ${this.token}`;
    }
    if (opts.json) {
      headers["content-type"] = "application/json";
    }
    if (opts.accept) {
      headers.accept = opts.accept;
    }
    return headers;
  }
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = globalThis.atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function randomStreamId(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function innerErrorMessage(inner: E2eRpcResponse): string {
  const raw = (inner.body as { error?: unknown } | undefined)?.error;
  return typeof raw === "string" && raw !== "" ? raw : `error ${inner.status}`;
}

/**
 * Decodes and validates a base64url-encoded `#pair=` JSON payload, normalizing its computer URL
 * and verifying protocol version, 32-byte token, and 65-byte uncompressed P-256 public key.
 */
export function parsePairingPayload(encoded: string): PairingPayload | null {
  const trimmed = encoded.trim();
  if (trimmed === "") return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decoder.decode(b64uDecode(trimmed)));
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1) return null;
  if (typeof obj.url !== "string") return null;
  const url = normalizeMachineUrl(obj.url);
  if (!url) return null;
  if (typeof obj.name !== "string" || obj.name.trim() === "") return null;
  if (typeof obj.token !== "string" || typeof obj.pub !== "string") return null;

  let tokenBytes: Uint8Array;
  let pubBytes: Uint8Array;
  try {
    tokenBytes = b64uDecode(obj.token);
    pubBytes = b64uDecode(obj.pub);
  } catch {
    return null;
  }
  if (tokenBytes.byteLength !== PAIR_TOKEN_BYTES) return null;
  if (pubBytes.byteLength !== P256_RAW_PUBLIC_BYTES || pubBytes[0] !== 0x04) return null;

  return {
    v: 1,
    url,
    name: obj.name.trim(),
    token: obj.token,
    pub: obj.pub,
  };
}

/**
 * Parses a pairing link from a full `https://.../#pair=...` URL, bare `#pair=...` fragment,
 * `pair=...`, or raw base64url payload. Rejects query-string `?pair=` links.
 */
export function parsePairingLink(raw: string): PairingPayload | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;

  let candidate: string;
  const hashIdx = trimmed.indexOf("#");
  if (hashIdx >= 0) {
    const fragment = trimmed.slice(hashIdx + 1);
    if (!fragment.startsWith("pair=")) return null;
    candidate = fragment.slice(5);
  } else if (trimmed.startsWith("pair=")) {
    candidate = trimmed.slice(5);
  } else if (trimmed.includes("://") || trimmed.includes("?")) {
    return null;
  } else {
    candidate = trimmed;
  }
  return parsePairingPayload(candidate);
}

export interface CompletePairingOptions {
  readonly payload: PairingPayload;
  readonly deviceName: string;
  readonly vault: KeyVault;
  readonly fetchFn?: typeof fetch;
}

export type CompletePairingResult =
  | {
      readonly ok: true;
      readonly device_id: string;
      readonly host: string;
      readonly sas: string;
      readonly url: string;
    }
  | { readonly ok: false; readonly error: string };

/**
 * Completes ECDH P-256 pairing against `POST /api/mobile/pair/finish`, verifies the server's
 * encrypted `s2c:confirm` envelope and local 6-character SAS code, and stores the derived
 * non-extractable AES-256-GCM key (`extractable: false`) in `vault`.
 */
export async function completePairing(
  opts: CompletePairingOptions,
): Promise<CompletePairingResult> {
  const baseUrl = normalizeMachineUrl(opts.payload.url);
  if (!baseUrl) return { ok: false, error: "Invalid pairing payload." };

  let tokenBytes: Uint8Array;
  let peerPubBytes: Uint8Array;
  try {
    tokenBytes = b64uDecode(opts.payload.token);
    peerPubBytes = b64uDecode(opts.payload.pub);
  } catch {
    return { ok: false, error: "Invalid pairing payload." };
  }
  if (
    tokenBytes.byteLength !== PAIR_TOKEN_BYTES ||
    peerPubBytes.byteLength !== P256_RAW_PUBLIC_BYTES ||
    peerPubBytes[0] !== 0x04
  ) {
    tokenBytes.fill(0);
    return { ok: false, error: "Invalid pairing payload." };
  }

  try {
    const fetchFn = opts.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    const { privateKey, publicRaw } = await generateEcdhKeyPair();
    const phonePubB64 = b64uEncode(publicRaw);
    const reqBody: PairingFinishBody = {
      v: 1,
      token: opts.payload.token,
      pub: phonePubB64,
      device_name: opts.deviceName.trim() || "Mobile",
    };

    let res: Response;
    try {
      res = await fetchFn(`${baseUrl}/api/mobile/pair/finish`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(reqBody),
      });
    } catch {
      return { ok: false, error: NETWORK_ERROR };
    }

    if (!res.ok) {
      const err = await readError(res);
      return { ok: false, error: err.error };
    }

    const reply = (await res.json().catch(() => undefined)) as PairingFinishReply | undefined;
    if (
      !reply ||
      typeof reply !== "object" ||
      reply.v !== 1 ||
      typeof reply.device_id !== "string" ||
      reply.device_id.trim() === "" ||
      typeof reply.host !== "string" ||
      reply.host.trim() === "" ||
      typeof reply.sas !== "string" ||
      reply.sas.trim() === "" ||
      typeof reply.confirm !== "object" ||
      reply.confirm === null
    ) {
      return { ok: false, error: "Invalid pairing response from computer." };
    }

    let rawKey: Uint8Array;
    try {
      rawKey = await deriveDeviceKeyBytes(privateKey, peerPubBytes, tokenBytes, reply.device_id);
    } catch {
      return { ok: false, error: "Pairing key derivation failed." };
    }

    let key: DeviceKey;
    try {
      key = await importAesKey(rawKey, false);
    } catch {
      return { ok: false, error: "Failed to import device key." };
    } finally {
      rawKey.fill(0);
    }

    let confirm: { ok?: unknown; host?: unknown; device_id?: unknown };
    try {
      confirm = await openEnvelope<{ ok?: unknown; host?: unknown; device_id?: unknown }>(
        key,
        "s2c:confirm",
        reply.confirm,
      );
    } catch {
      return { ok: false, error: "Pairing confirmation could not be verified." };
    }

    if (
      confirm.ok !== true ||
      reply.confirm.device_id !== reply.device_id ||
      confirm.device_id !== reply.device_id ||
      confirm.host !== reply.host
    ) {
      return { ok: false, error: "Pairing confirmation mismatch." };
    }

    const expectedSas = await sasCode(
      opts.payload.token,
      opts.payload.pub,
      phonePubB64,
      reply.device_id,
    );
    if (expectedSas !== reply.sas) {
      return { ok: false, error: "Pairing verification code mismatch." };
    }

    try {
      await opts.vault.put({ device_id: reply.device_id, key, next_seq: 1 });
    } catch (err) {
      return {
        ok: false,
        error: errorMessage(err, "Could not save device key on this device."),
      };
    }
    return {
      ok: true,
      device_id: reply.device_id,
      host: reply.host,
      sas: expectedSas,
      url: baseUrl,
    };
  } finally {
    tokenBytes.fill(0);
  }
}

export interface E2eTransportOptions {
  readonly machine: Machine;
  readonly vault: KeyVault;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
}

/**
 * End-to-end encrypted `MachineTransport` using per-device non-extractable AES-256-GCM keys from
 * `KeyVault` over `POST /api/mobile/rpc` and `POST /api/mobile/stream`.
 */
export class E2eTransport implements MachineTransport {
  readonly machine: Machine;
  private readonly baseUrl: string;
  private readonly vault: KeyVault;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;

  constructor(options: E2eTransportOptions) {
    this.machine = options.machine;
    this.baseUrl = options.machine.url.replace(/\/+$/, "");
    this.vault = options.vault;
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.now = options.now ?? (() => Date.now());
  }

  async request<T>(req: TransportRequest): Promise<Called<T>> {
    const rpc = await this.sendRpc(req);
    if (!rpc.ok) return rpc;

    const inner = rpc.body;
    if (inner.status >= 200 && inner.status < 300) {
      if (inner.body !== undefined) return { ok: true, body: inner.body as T };
      if (inner.text !== undefined) return { ok: true, body: inner.text as unknown as T };
      return { ok: false, status: inner.status, error: `error ${inner.status}` };
    }
    return { ok: false, status: inner.status, error: innerErrorMessage(inner) };
  }

  async blob(path: string, repo?: string, signal?: AbortSignal): Promise<Called<Blob>> {
    const rpc = await this.sendRpc({ method: "GET", path, repo, signal });
    if (!rpc.ok) return rpc;

    const inner = rpc.body;
    if (inner.status < 200 || inner.status >= 300) {
      return { ok: false, status: inner.status, error: innerErrorMessage(inner) };
    }
    if (typeof inner.body_b64 === "string") {
      try {
        const bytes = decodeBase64(inner.body_b64);
        return {
          ok: true,
          body: new Blob([bytes], { type: inner.content_type || "application/octet-stream" }),
        };
      } catch {
        return { ok: false, status: 0, error: "Invalid binary response from server." };
      }
    }
    if (typeof inner.text === "string") {
      return {
        ok: true,
        body: new Blob([inner.text], { type: inner.content_type || "text/plain" }),
      };
    }
    return { ok: false, status: inner.status, error: "Invalid binary response from server." };
  }

  stream(repo: string, handlers: StreamHandlers): () => void {
    const controller = new AbortController();
    void this.runStream(repo, handlers, controller);
    return () => controller.abort();
  }

  private async sendRpc(req: TransportRequest): Promise<Called<E2eRpcResponse>> {
    const deviceId = this.machine.device_id;
    if (deviceId === null) {
      return { ok: false, status: 401, error: PAIRING_REQUIRED_ERROR };
    }

    let allocated: { key: DeviceKey; seq: number } | null;
    try {
      allocated = await this.vault.allocateSeq(deviceId);
    } catch (err) {
      return {
        ok: false,
        status: 0,
        error: errorMessage(err, "Could not access device key store."),
      };
    }
    if (!allocated) {
      return { ok: false, status: 401, error: PAIRING_REQUIRED_ERROR };
    }

    const rpcPayload: E2eRpcRequest = {
      method: req.method,
      path: req.path,
      ...(req.repo !== undefined ? { repo: req.repo } : {}),
      ...(req.body !== undefined ? { body: req.body } : {}),
    };

    let env: E2eEnvelope;
    try {
      env = await sealEnvelope(
        allocated.key,
        { device_id: deviceId, dir: "c2s:rpc", seq: allocated.seq, ts: this.now() },
        rpcPayload,
      );
    } catch {
      return { ok: false, status: 0, error: "Failed to encrypt request." };
    }

    let res: Response;
    try {
      const fetchFn = this.fetchFn;
      res = await fetchFn(`${this.baseUrl}/api/mobile/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(env),
        ...(req.signal ? { signal: req.signal } : {}),
      });
    } catch {
      return { ok: false, error: NETWORK_ERROR, status: 0 };
    }

    if (res.status === 401) {
      return { ok: false, status: 401, error: DEVICE_REVOKED_ERROR };
    }
    if (!res.ok) {
      return await readError(res);
    }

    const replyEnv = (await res.json().catch(() => undefined)) as E2eEnvelope | undefined;
    if (
      !replyEnv ||
      typeof replyEnv !== "object" ||
      replyEnv.device_id !== deviceId ||
      replyEnv.seq !== allocated.seq
    ) {
      return { ok: false, status: 0, error: "Invalid encrypted response from server." };
    }

    let inner: E2eRpcResponse;
    try {
      inner = await openEnvelope<E2eRpcResponse>(allocated.key, "s2c:rpc", replyEnv);
    } catch {
      return { ok: false, status: 0, error: "Invalid encrypted response from server." };
    }

    if (typeof inner !== "object" || inner === null || typeof inner.status !== "number") {
      return { ok: false, status: 0, error: "Invalid encrypted response from server." };
    }
    return { ok: true, body: inner };
  }

  private async runStream(
    repo: string,
    handlers: StreamHandlers,
    controller: AbortController,
  ): Promise<void> {
    const { signal } = controller;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let failed = false;

    const failStream = (msg: string): void => {
      if (failed || signal.aborted) return;
      failed = true;
      controller.abort();
      handlers.onError?.(msg);
    };

    const cancelReader = (): void => {
      void reader?.cancel().catch(() => undefined);
    };
    signal.addEventListener("abort", cancelReader, { once: true });

    try {
      const deviceId = this.machine.device_id;
      if (deviceId === null) {
        failStream(PAIRING_REQUIRED_ERROR);
        return;
      }

      const allocated = await this.vault.allocateSeq(deviceId);
      if (signal.aborted) return;
      if (!allocated) {
        failStream(PAIRING_REQUIRED_ERROR);
        return;
      }

      const streamId = randomStreamId();
      const openPayload: E2eStreamOpen = { repo, stream_id: streamId };
      const env = await sealEnvelope(
        allocated.key,
        { device_id: deviceId, dir: "c2s:stream", seq: allocated.seq, ts: this.now() },
        openPayload,
      );
      if (signal.aborted) return;

      const fetchFn = this.fetchFn;
      const res = await fetchFn(`${this.baseUrl}/api/mobile/stream`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify(env),
        signal,
      });
      if (signal.aborted) return;

      if (res.status === 401) {
        failStream(DEVICE_REVOKED_ERROR);
        return;
      }
      if (!res.ok) {
        const err = await readError(res);
        failStream(err.error);
        return;
      }
      if (!res.body) {
        failStream("Stream response has no body");
        return;
      }

      handlers.onOpen?.();
      if (signal.aborted) return;

      let expectedSeq = 1;
      let chain: Promise<void> = Promise.resolve();
      reader = res.body.getReader();

      await parseSseChunks(reader, (payload) => {
        if (failed || signal.aborted) return;
        chain = chain.then(async () => {
          if (failed || signal.aborted) return;
          let frame: E2eStreamFrame;
          try {
            frame = JSON.parse(payload) as E2eStreamFrame;
          } catch {
            failStream("Invalid encrypted stream frame.");
            return;
          }
          const seq = expectedSeq++;
          try {
            const msg = await openStreamFrame<ChannelMsg>(
              allocated.key,
              { device_id: deviceId, stream_id: streamId, expected_seq: seq },
              frame,
            );
            if (failed || signal.aborted) return;
            handlers.onMessage(msg);
          } catch (err) {
            if (err instanceof ReplayError) {
              failStream("Stream sequence error — reconnecting.");
            } else if (err instanceof DecryptError || err instanceof E2eError) {
              failStream("Stream decryption failed.");
            } else {
              failStream(errorMessage(err, "Stream decryption failed."));
            }
          }
        });
      });

      await chain;
      failStream("Stream closed.");
    } catch (err) {
      failStream(errorMessage(err, NETWORK_ERROR));
    } finally {
      signal.removeEventListener("abort", cancelReader);
      reader?.releaseLock();
    }
  }
}

export type RequestHandler<T = unknown> = (
  req: TransportRequest,
) => Called<T> | undefined | Promise<Called<T> | undefined>;

export type BlobHandler = (
  path: string,
  repo?: string,
  signal?: AbortSignal,
) => Called<Blob> | undefined | Promise<Called<Blob> | undefined>;

interface RequestRoute {
  readonly method?: TransportRequest["method"];
  readonly path?: string;
  readonly handler: RequestHandler<unknown>;
}

interface BlobRoute {
  readonly path?: string;
  readonly handler: BlobHandler;
}

interface FakeStreamSub {
  readonly repo: string;
  readonly handlers: StreamHandlers;
  active: boolean;
}

function pathMatches(pattern: string | undefined, actual: string): boolean {
  if (pattern === undefined) return true;
  if (actual === pattern) return true;
  return !pattern.includes("?") && actual.split("?")[0] === pattern;
}

async function runWithAbort<T>(
  signal: AbortSignal | undefined,
  work: () => Promise<Called<T>>,
): Promise<Called<T>> {
  if (signal?.aborted) {
    return { ok: false, error: NETWORK_ERROR, status: 0 };
  }

  const workPromise = work().catch(
    (err: unknown): Called<T> => ({
      ok: false,
      error: errorMessage(err, NETWORK_ERROR),
      status: 0,
    }),
  );

  if (!signal) return workPromise;

  return new Promise<Called<T>>((resolve) => {
    const onAbort = (): void => {
      resolve({ ok: false, error: NETWORK_ERROR, status: 0 });
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void workPromise.then((result) => {
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    });
  });
}

/** In-memory `MachineTransport` fake for offline unit tests (supports async handlers, aborts, and SSE pushes). */
export class FakeMachineTransport implements MachineTransport {
  readonly machine: Machine;
  readonly requests: TransportRequest[] = [];
  readonly blobRequests: {
    readonly path: string;
    readonly repo?: string;
    readonly signal?: AbortSignal;
  }[] = [];

  private readonly requestRoutes: RequestRoute[] = [];
  private readonly blobRoutes: BlobRoute[] = [];
  private readonly streams = new Set<FakeStreamSub>();

  constructor(machine: Machine) {
    this.machine = machine;
  }

  onRequest(handler: RequestHandler): this;
  onRequest(path: string, handler: RequestHandler): this;
  onRequest(method: TransportRequest["method"], path: string, handler: RequestHandler): this;
  onRequest(
    first: TransportRequest["method"] | string | RequestHandler,
    second?: string | RequestHandler,
    third?: RequestHandler,
  ): this {
    if (typeof first === "function") {
      this.requestRoutes.push({ handler: first });
    } else if (typeof second === "function") {
      this.requestRoutes.push({ path: first, handler: second });
    } else if (typeof second === "string" && typeof third === "function") {
      this.requestRoutes.push({
        method: first as TransportRequest["method"],
        path: second,
        handler: third,
      });
    }
    return this;
  }

  onBlob(handler: BlobHandler): this;
  onBlob(path: string, handler: BlobHandler): this;
  onBlob(first: string | BlobHandler, second?: BlobHandler): this {
    if (typeof first === "function") {
      this.blobRoutes.push({ handler: first });
    } else if (typeof second === "function") {
      this.blobRoutes.push({ path: first, handler: second });
    }
    return this;
  }

  async request<T>(req: TransportRequest): Promise<Called<T>> {
    this.requests.push(req);
    return runWithAbort(req.signal, async () => {
      for (let i = this.requestRoutes.length - 1; i >= 0; i--) {
        const route = this.requestRoutes[i];
        if (route.method !== undefined && route.method !== req.method) continue;
        if (!pathMatches(route.path, req.path)) continue;
        const result = await route.handler(req);
        if (result !== undefined) return result as Called<T>;
      }
      return { ok: false, error: `unhandled request: ${req.method} ${req.path}`, status: 404 };
    });
  }

  async blob(path: string, repo?: string, signal?: AbortSignal): Promise<Called<Blob>> {
    this.blobRequests.push({ path, repo, signal });
    return runWithAbort(signal, async () => {
      for (let i = this.blobRoutes.length - 1; i >= 0; i--) {
        const route = this.blobRoutes[i];
        if (!pathMatches(route.path, path)) continue;
        const result = await route.handler(path, repo, signal);
        if (result !== undefined) return result;
      }
      return { ok: false, error: `unhandled blob: ${path}`, status: 404 };
    });
  }

  stream(repo: string, handlers: StreamHandlers): () => void {
    const sub: FakeStreamSub = { repo, handlers, active: true };
    this.streams.add(sub);
    handlers.onOpen?.();
    return () => {
      sub.active = false;
      this.streams.delete(sub);
    };
  }

  emit(repo: string, msg: ChannelMsg): void {
    for (const sub of [...this.streams]) {
      if (sub.active && sub.repo === repo) {
        sub.handlers.onMessage(msg);
      }
    }
  }

  failStream(repo: string, err: string): void {
    const matching = [...this.streams].filter((sub) => sub.active && sub.repo === repo);
    for (const sub of matching) {
      sub.active = false;
      this.streams.delete(sub);
    }
    for (const sub of matching) {
      sub.handlers.onError?.(err);
    }
  }
}
