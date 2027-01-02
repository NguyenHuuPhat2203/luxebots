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
} from "../../src/core/e2e.ts";
import type {
  ChannelMessage,
  E2eEnvelope,
  E2eRpcRequest,
  E2eRpcResponse,
  E2eStreamFrame,
  E2eStreamOpen,
  PairingFinishBody,
  PairingFinishReply,
  PairingPayload,
} from "../../src/core/wire.ts";
import type { CallResult } from "../../ui/src/api.ts";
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
  readonly onMessage: (msg: ChannelMessage) => void;
  readonly onOpen?: () => void;
  readonly onError?: (err: string) => void;
}

export interface MachineTransport {
  readonly machine: Machine;
  request<T>(req: TransportRequest): Promise<CallResult<T>>;
  blob(path: string, repo?: string, signal?: AbortSignal): Promise<CallResult<Blob>>;
  stream(repo: string, handlers: StreamHandlers): () => void;
}

export interface DirectTransportOptions {
  readonly machine: Machine;
  readonly fetchFn?: typeof fetch;
  readonly token?: string;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== "" ? error.message : fallback;
}

async function readError(
  response: Response,
): Promise<{ ok: false; error: string; status: number }> {
  const body = await response.json().catch((): undefined => undefined);
  const raw = (body as { error?: unknown } | undefined)?.error;
  return {
    ok: false,
    error: typeof raw === "string" && raw !== "" ? raw : `error ${response.status}`,
    status: response.status,
  };
}

function extractSseData(block: string): string | null {
  const dataLines: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith(":")) continue;
    if (line === "data") dataLines.push("");
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
  }
  return dataLines.length > 0 ? dataLines.join("\n") : null;
}

function drainSseBuffer(buffer: string, onData: (payload: string) => void): string {
  let remaining = buffer;
  for (
    let match = /\r?\n\r?\n/.exec(remaining);
    match !== null;
    match = /\r?\n\r?\n/.exec(remaining)
  ) {
    const block = remaining.slice(0, match.index);
    remaining = remaining.slice(match.index + match[0].length);
    const data = extractSseData(block);
    if (data !== null) onData(data);
  }
  return remaining;
}

export async function parseSseChunks(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onData: (payload: string) => void,
): Promise<void> {
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (value !== undefined) {
      buffer = drainSseBuffer(buffer + decoder.decode(value, { stream: !done }), onData);
    }
    if (done) {
      drainSseBuffer(buffer + decoder.decode(), onData);
      return;
    }
  }
}

export class DirectTransport implements MachineTransport {
  readonly machine: Machine;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly token: string | undefined;

  constructor(options: DirectTransportOptions) {
    this.machine = options.machine;
    this.baseUrl = options.machine.url.replace(/\/+$/, "");
    this.fetchFn =
      options.fetchFn ??
      ((input: string | URL | Request, init?: RequestInit): Promise<Response> =>
        globalThis.fetch(input, init));
    this.token = options.token;
  }

  async request<T>(req: TransportRequest): Promise<CallResult<T>> {
    try {
      const hasBody = req.body !== undefined;
      const fetchFn = this.fetchFn;
      const response = await fetchFn(this.buildUrl(req.path), {
        method: req.method,
        headers: this.buildHeaders({ repo: req.repo, json: hasBody }),
        ...(hasBody ? { body: JSON.stringify(req.body) } : {}),
        ...(req.signal ? { signal: req.signal } : {}),
      });
      if (response.ok) {
        const body = await response.json().catch((): undefined => undefined);
        if (body !== undefined) return { ok: true, body: body as T };
        return { ok: false, error: `error ${response.status}`, status: response.status };
      }
      return await readError(response);
    } catch {
      return { ok: false, error: NETWORK_ERROR, status: 0 };
    }
  }

  async blob(path: string, repo?: string, signal?: AbortSignal): Promise<CallResult<Blob>> {
    try {
      const fetchFn = this.fetchFn;
      const response = await fetchFn(this.buildUrl(path), {
        method: "GET",
        headers: this.buildHeaders({ repo }),
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) return await readError(response);
      return { ok: true, body: await response.blob() };
    } catch {
      return { ok: false, error: NETWORK_ERROR, status: 0 };
    }
  }

  stream(repo: string, handlers: StreamHandlers): () => void {
    const controller = new AbortController();
    void this.runStream(repo, handlers, controller.signal);
    return (): void => controller.abort();
  }

  private async runStream(
    repo: string,
    handlers: StreamHandlers,
    signal: AbortSignal,
  ): Promise<void> {
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    const cancelReader = (): void => {
      void reader?.cancel().catch((): undefined => undefined);
    };
    signal.addEventListener("abort", cancelReader, { once: true });

    try {
      const body = await this.openStreamBody(repo, handlers, signal);
      if (body === null) return;
      handlers.onOpen?.();
      if (signal.aborted) return;

      reader = body.getReader();
      await parseSseChunks(reader, (payload): void => {
        if (!signal.aborted) deliverDirectMessage(payload, handlers);
      });
      if (!signal.aborted) handlers.onError?.("Stream closed.");
    } catch (error) {
      if (!signal.aborted) handlers.onError?.(errorMessage(error, NETWORK_ERROR));
    } finally {
      signal.removeEventListener("abort", cancelReader);
      reader?.releaseLock();
    }
  }

  private async openStreamBody(
    repo: string,
    handlers: StreamHandlers,
    signal: AbortSignal,
  ): Promise<ReadableStream<Uint8Array> | null> {
    const fetchFn = this.fetchFn;
    const response = await fetchFn(this.buildUrl("/api/stream"), {
      method: "GET",
      headers: this.buildHeaders({ repo, accept: "text/event-stream" }),
      signal,
    });
    if (signal.aborted) return null;
    if (!response.ok) {
      const err = await readError(response);
      if (!signal.aborted) handlers.onError?.(err.error);
      return null;
    }
    if (!response.body) {
      if (!signal.aborted) handlers.onError?.("Stream response has no body");
      return null;
    }
    return response.body;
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
    if (opts.repo !== undefined) headers[REPO_HEADER] = encodeURIComponent(opts.repo);
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (opts.json) headers["content-type"] = "application/json";
    if (opts.accept) headers.accept = opts.accept;
    return headers;
  }
}

function deliverDirectMessage(payload: string, handlers: StreamHandlers): void {
  let msg: ChannelMessage;
  try {
    msg = JSON.parse(payload) as ChannelMessage;
  } catch (error) {
    handlers.onError?.(errorMessage(error, "Invalid SSE JSON payload"));
    return;
  }
  handlers.onMessage(msg);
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

function decodePairKeys(
  token: string,
  pub: string,
): {
  readonly tokenBytes: Uint8Array;
  readonly pubBytes: Uint8Array;
} | null {
  try {
    const tokenBytes = b64uDecode(token);
    const pubBytes = b64uDecode(pub);
    if (tokenBytes.byteLength !== PAIR_TOKEN_BYTES) {
      tokenBytes.fill(0);
      return null;
    }
    if (pubBytes.byteLength !== P256_RAW_PUBLIC_BYTES || pubBytes[0] !== 0x04) {
      tokenBytes.fill(0);
      return null;
    }
    return { tokenBytes, pubBytes };
  } catch {
    return null;
  }
}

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
  if (obj.version !== 1 || typeof obj.url !== "string") return null;
  const url = normalizeMachineUrl(obj.url);
  if (!url || typeof obj.name !== "string" || obj.name.trim() === "") return null;
  if (typeof obj.token !== "string" || typeof obj.pub !== "string") return null;

  const decoded = decodePairKeys(obj.token, obj.pub);
  if (decoded === null) return null;
  decoded.tokenBytes.fill(0);

  return {
    version: 1,
    url,
    name: obj.name.trim(),
    token: obj.token,
    pub: obj.pub,
  };
}

export function parsePairingLink(raw: string): PairingPayload | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;

  const hashIdx = trimmed.indexOf("#");
  if (hashIdx >= 0) {
    const fragment = trimmed.slice(hashIdx + 1);
    return fragment.startsWith("pair=") ? parsePairingPayload(fragment.slice(5)) : null;
  }
  if (trimmed.startsWith("pair=")) return parsePairingPayload(trimmed.slice(5));
  if (trimmed.includes("://") || trimmed.includes("?")) return null;
  return parsePairingPayload(trimmed);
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

function isValidFinishReply(reply: unknown): reply is PairingFinishReply {
  if (!reply || typeof reply !== "object") return false;
  const obj = reply as Partial<PairingFinishReply>;
  return (
    obj.version === 1 &&
    typeof obj.device_id === "string" &&
    obj.device_id.trim() !== "" &&
    typeof obj.host === "string" &&
    obj.host.trim() !== "" &&
    typeof obj.sas === "string" &&
    obj.sas.trim() !== "" &&
    typeof obj.confirm === "object" &&
    obj.confirm !== null
  );
}

async function sendPairingFinish(
  baseUrl: string,
  reqBody: PairingFinishBody,
  fetchFn: typeof fetch,
): Promise<
  | { readonly ok: true; readonly reply: PairingFinishReply }
  | { readonly ok: false; readonly error: string }
> {
  let response: Response;
  try {
    response = await fetchFn(`${baseUrl}/api/mobile/pair/finish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(reqBody),
    });
  } catch {
    return { ok: false, error: NETWORK_ERROR };
  }

  if (!response.ok) {
    const err = await readError(response);
    return { ok: false, error: err.error };
  }

  const reply = await response.json().catch((): undefined => undefined);
  if (!isValidFinishReply(reply)) {
    return { ok: false, error: "Invalid pairing response from computer." };
  }
  return { ok: true, reply };
}

async function deriveAndImportPairKey(
  privateKey: Awaited<ReturnType<typeof generateEcdhKeyPair>>["privateKey"],
  peerPubBytes: Uint8Array,
  tokenBytes: Uint8Array,
  deviceId: string,
): Promise<
  { readonly ok: true; readonly key: DeviceKey } | { readonly ok: false; readonly error: string }
> {
  let rawKey: Uint8Array;
  try {
    rawKey = await deriveDeviceKeyBytes(privateKey, peerPubBytes, tokenBytes, deviceId);
  } catch {
    return { ok: false, error: "Pairing key derivation failed." };
  }
  try {
    return { ok: true, key: await importAesKey(rawKey, false) };
  } catch {
    return { ok: false, error: "Failed to import device key." };
  } finally {
    rawKey.fill(0);
  }
}

async function verifyPairingReply(
  key: DeviceKey,
  reply: PairingFinishReply,
  payload: PairingPayload,
  phonePubB64: string,
): Promise<
  { readonly ok: true; readonly sas: string } | { readonly ok: false; readonly error: string }
> {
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

  const expectedSas = await sasCode(payload.token, payload.pub, phonePubB64, reply.device_id);
  if (expectedSas !== reply.sas) {
    return { ok: false, error: "Pairing verification code mismatch." };
  }
  return { ok: true, sas: expectedSas };
}

export async function completePairing(
  opts: CompletePairingOptions,
): Promise<CompletePairingResult> {
  const baseUrl = normalizeMachineUrl(opts.payload.url);
  if (!baseUrl) return { ok: false, error: "Invalid pairing payload." };
  const decoded = decodePairKeys(opts.payload.token, opts.payload.pub);
  if (decoded === null) return { ok: false, error: "Invalid pairing payload." };

  try {
    const fetchFn =
      opts.fetchFn ??
      ((input: string | URL | Request, init?: RequestInit): Promise<Response> =>
        globalThis.fetch(input, init));
    const { privateKey, publicRaw } = await generateEcdhKeyPair();
    const phonePubB64 = b64uEncode(publicRaw);
    const reqBody: PairingFinishBody = {
      version: 1,
      token: opts.payload.token,
      pub: phonePubB64,
      device_name: opts.deviceName.trim() || "Mobile",
    };

    const finished = await sendPairingFinish(baseUrl, reqBody, fetchFn);
    if (!finished.ok) return finished;

    const derived = await deriveAndImportPairKey(
      privateKey,
      decoded.pubBytes,
      decoded.tokenBytes,
      finished.reply.device_id,
    );
    if (!derived.ok) return derived;

    const verified = await verifyPairingReply(
      derived.key,
      finished.reply,
      opts.payload,
      phonePubB64,
    );
    if (!verified.ok) return verified;

    try {
      await opts.vault.put({ device_id: finished.reply.device_id, key: derived.key, next_seq: 1 });
    } catch (error) {
      return { ok: false, error: errorMessage(error, "Could not save device key on this device.") };
    }
    return {
      ok: true,
      device_id: finished.reply.device_id,
      host: finished.reply.host,
      sas: verified.sas,
      url: baseUrl,
    };
  } finally {
    decoded.tokenBytes.fill(0);
  }
}

export interface E2eTransportOptions {
  readonly machine: Machine;
  readonly vault: KeyVault;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
}

function mapStreamFrameError(error: unknown): string {
  if (error instanceof ReplayError) return "Stream sequence error — reconnecting.";
  if (error instanceof DecryptError || error instanceof E2eError)
    return "Stream decryption failed.";
  return errorMessage(error, "Stream decryption failed.");
}

function parseBlobFromInner(inner: E2eRpcResponse): CallResult<Blob> {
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

async function decodeRpcReply(
  response: Response,
  deviceId: string,
  seq: number,
  key: DeviceKey,
): Promise<CallResult<E2eRpcResponse>> {
  if (response.status === 401) return { ok: false, status: 401, error: DEVICE_REVOKED_ERROR };
  if (!response.ok) return await readError(response);

  const replyEnv = (await response.json().catch((): undefined => undefined)) as
    | E2eEnvelope
    | undefined;
  if (
    !replyEnv ||
    typeof replyEnv !== "object" ||
    replyEnv.device_id !== deviceId ||
    replyEnv.seq !== seq
  ) {
    return { ok: false, status: 0, error: "Invalid encrypted response from server." };
  }

  let inner: E2eRpcResponse;
  try {
    inner = await openEnvelope<E2eRpcResponse>(key, "s2c:rpc", replyEnv);
  } catch {
    return { ok: false, status: 0, error: "Invalid encrypted response from server." };
  }

  if (typeof inner !== "object" || inner === null || typeof inner.status !== "number") {
    return { ok: false, status: 0, error: "Invalid encrypted response from server." };
  }
  return { ok: true, body: inner };
}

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
    this.fetchFn =
      options.fetchFn ??
      ((input: string | URL | Request, init?: RequestInit): Promise<Response> =>
        globalThis.fetch(input, init));
    this.now = options.now ?? ((): number => Date.now());
  }

  async request<T>(req: TransportRequest): Promise<CallResult<T>> {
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

  async blob(path: string, repo?: string, signal?: AbortSignal): Promise<CallResult<Blob>> {
    const rpc = await this.sendRpc({ method: "GET", path, repo, signal });
    return rpc.ok ? parseBlobFromInner(rpc.body) : rpc;
  }

  stream(repo: string, handlers: StreamHandlers): () => void {
    const controller = new AbortController();
    void this.runStream(repo, handlers, controller);
    return (): void => controller.abort();
  }

  private async allocateKey(): Promise<
    | {
        readonly ok: true;
        readonly deviceId: string;
        readonly key: DeviceKey;
        readonly seq: number;
      }
    | { readonly ok: false; readonly status: number; readonly error: string }
  > {
    const deviceId = this.machine.device_id;
    if (deviceId === null) return { ok: false, status: 401, error: PAIRING_REQUIRED_ERROR };
    try {
      const allocated = await this.vault.allocateSeq(deviceId);
      if (!allocated) return { ok: false, status: 401, error: PAIRING_REQUIRED_ERROR };
      return { ok: true, deviceId, key: allocated.key, seq: allocated.seq };
    } catch (error) {
      return {
        ok: false,
        status: 0,
        error: errorMessage(error, "Could not access device key store."),
      };
    }
  }

  private async sendRpc(req: TransportRequest): Promise<CallResult<E2eRpcResponse>> {
    const allocated = await this.allocateKey();
    if (!allocated.ok) return allocated;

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
        { device_id: allocated.deviceId, dir: "c2s:rpc", seq: allocated.seq, ts: this.now() },
        rpcPayload,
      );
    } catch {
      return { ok: false, status: 0, error: "Failed to encrypt request." };
    }

    let response: Response;
    try {
      const fetchFn = this.fetchFn;
      response = await fetchFn(`${this.baseUrl}/api/mobile/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(env),
        ...(req.signal ? { signal: req.signal } : {}),
      });
    } catch {
      return { ok: false, error: NETWORK_ERROR, status: 0 };
    }

    return decodeRpcReply(response, allocated.deviceId, allocated.seq, allocated.key);
  }

  private async openEncryptedStream(
    repo: string,
    signal: AbortSignal,
    failStream: (msg: string) => void,
  ): Promise<{
    readonly body: ReadableStream<Uint8Array>;
    readonly deviceId: string;
    readonly key: DeviceKey;
    readonly streamId: string;
  } | null> {
    const allocated = await this.allocateKey();
    if (signal.aborted) return null;
    if (!allocated.ok) {
      failStream(allocated.error);
      return null;
    }

    const streamId = randomStreamId();
    const openPayload: E2eStreamOpen = { repo, stream_id: streamId };
    const env = await sealEnvelope(
      allocated.key,
      { device_id: allocated.deviceId, dir: "c2s:stream", seq: allocated.seq, ts: this.now() },
      openPayload,
    );
    if (signal.aborted) return null;

    const fetchFn = this.fetchFn;
    const response = await fetchFn(`${this.baseUrl}/api/mobile/stream`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify(env),
      signal,
    });
    if (signal.aborted) return null;
    if (response.status === 401) {
      failStream(DEVICE_REVOKED_ERROR);
      return null;
    }
    if (!response.ok) {
      const err = await readError(response);
      failStream(err.error);
      return null;
    }
    if (!response.body) {
      failStream("Stream response has no body");
      return null;
    }
    return { body: response.body, deviceId: allocated.deviceId, key: allocated.key, streamId };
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
      void reader?.cancel().catch((): undefined => undefined);
    };
    signal.addEventListener("abort", cancelReader, { once: true });

    try {
      const opened = await this.openEncryptedStream(repo, signal, failStream);
      if (opened === null) return;
      handlers.onOpen?.();
      if (signal.aborted) return;

      reader = opened.body.getReader();
      await this.consumeEncryptedStream(
        reader,
        opened,
        handlers,
        (): boolean => failed || signal.aborted,
        failStream,
      );
      failStream("Stream closed.");
    } catch (error) {
      failStream(errorMessage(error, NETWORK_ERROR));
    } finally {
      signal.removeEventListener("abort", cancelReader);
      reader?.releaseLock();
    }
  }

  private async consumeEncryptedStream(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    opened: { readonly deviceId: string; readonly key: DeviceKey; readonly streamId: string },
    handlers: StreamHandlers,
    isStopped: () => boolean,
    failStream: (msg: string) => void,
  ): Promise<void> {
    let expectedSeq = 1;
    let chain: Promise<void> = Promise.resolve();

    await parseSseChunks(reader, (payload): void => {
      if (isStopped()) return;
      chain = chain.then(async (): Promise<void> => {
        if (isStopped()) return;
        const seq = expectedSeq++;
        await decryptAndEmitFrame(payload, opened, seq, handlers, isStopped, failStream);
      });
    });

    await chain;
  }
}

async function decryptAndEmitFrame(
  payload: string,
  opened: { readonly deviceId: string; readonly key: DeviceKey; readonly streamId: string },
  seq: number,
  handlers: StreamHandlers,
  isStopped: () => boolean,
  failStream: (msg: string) => void,
): Promise<void> {
  let frame: E2eStreamFrame;
  try {
    frame = JSON.parse(payload) as E2eStreamFrame;
  } catch {
    failStream("Invalid encrypted stream frame.");
    return;
  }
  try {
    const msg = await openStreamFrame<ChannelMessage>(
      opened.key,
      { device_id: opened.deviceId, stream_id: opened.streamId, expected_seq: seq },
      frame,
    );
    if (!isStopped()) handlers.onMessage(msg);
  } catch (error) {
    failStream(mapStreamFrameError(error));
  }
}

export type RequestHandler<T = unknown> = (
  req: TransportRequest,
) => CallResult<T> | undefined | Promise<CallResult<T> | undefined>;

export type BlobHandler = (
  path: string,
  repo?: string,
  signal?: AbortSignal,
) => CallResult<Blob> | undefined | Promise<CallResult<Blob> | undefined>;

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
  if (pattern === undefined || actual === pattern) return true;
  return !pattern.includes("?") && actual.split("?")[0] === pattern;
}

async function runWithAbort<T>(
  signal: AbortSignal | undefined,
  work: () => Promise<CallResult<T>>,
): Promise<CallResult<T>> {
  if (signal?.aborted) return { ok: false, error: NETWORK_ERROR, status: 0 };

  const workPromise = work().catch(
    (error: unknown): CallResult<T> => ({
      ok: false,
      error: errorMessage(error, NETWORK_ERROR),
      status: 0,
    }),
  );
  if (!signal) return workPromise;

  return new Promise<CallResult<T>>((resolve): void => {
    const onAbort = (): void => resolve({ ok: false, error: NETWORK_ERROR, status: 0 });
    signal.addEventListener("abort", onAbort, { once: true });
    void workPromise.then((result): void => {
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    });
  });
}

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

  async request<T>(req: TransportRequest): Promise<CallResult<T>> {
    this.requests.push(req);
    return runWithAbort(req.signal, async (): Promise<CallResult<T>> => {
      for (let i = this.requestRoutes.length - 1; i >= 0; i--) {
        const route = this.requestRoutes[i];
        if (route.method !== undefined && route.method !== req.method) continue;
        if (!pathMatches(route.path, req.path)) continue;
        const result = await route.handler(req);
        if (result !== undefined) return result as CallResult<T>;
      }
      return { ok: false, error: `unhandled request: ${req.method} ${req.path}`, status: 404 };
    });
  }

  async blob(path: string, repo?: string, signal?: AbortSignal): Promise<CallResult<Blob>> {
    this.blobRequests.push({ path, repo, signal });
    return runWithAbort(signal, async (): Promise<CallResult<Blob>> => {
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
    return (): void => {
      sub.active = false;
      this.streams.delete(sub);
    };
  }

  emit(repo: string, msg: ChannelMessage): void {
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
