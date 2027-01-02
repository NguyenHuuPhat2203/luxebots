import type { E2eEnvelope, E2eStreamFrame } from "./wire.ts";

export const E2E_VERSION: 1 = 1;
export const CLOCK_SKEW_MS: number = 300_000;
export const REPLAY_WINDOW: number = 128;

const B64U_ALPHABET: string = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64U_LOOKUP: Int8Array = ((): Int8Array => {
  const table: Int8Array = new Int8Array(128).fill(-1);
  for (let i = 0; i < B64U_ALPHABET.length; i++) {
    table[B64U_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

const SAS_ALPHABET: string = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const AES_KEY_BYTES: number = 32;
const GCM_NONCE_BYTES: number = 12;
const GCM_TAG_BYTES: number = 16;
const P256_RAW_PUBLIC_BYTES: number = 65;
const PAIR_TOKEN_BYTES: number = 32;
const HKDF_INFO_PREFIX: string = "luxebots-mobile-e2e-v1|";
const SAS_PREFIX: string = "luxebots-sas-v1|";
const WINDOW_MASK: bigint = (1n << BigInt(REPLAY_WINDOW)) - 1n;

const encoder: InstanceType<typeof TextEncoder> = new TextEncoder();
const decoder: InstanceType<typeof TextDecoder> = new TextDecoder("utf-8", { fatal: true });

export class E2eError extends Error {
  override name: string = "E2eError";
}

export class DecryptError extends E2eError {
  override name: string = "DecryptError";
}

export class ReplayError extends E2eError {
  override name: string = "ReplayError";
}

export type EnvelopeDir = "c2s:rpc" | "s2c:rpc" | "c2s:stream" | "s2c:confirm";

type WebCryptoKey = Awaited<ReturnType<typeof globalThis.crypto.subtle.importKey>>;

function toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy: Uint8Array<ArrayBuffer> = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function encodeUtf8(text: string): Uint8Array<ArrayBuffer> {
  return toBufferSource(encoder.encode(text));
}

function randomNonce(): Uint8Array<ArrayBuffer> {
  const nonce: Uint8Array<ArrayBuffer> = new Uint8Array(GCM_NONCE_BYTES);
  globalThis.crypto.getRandomValues(nonce);
  return nonce;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function decodeBase64Char(text: string, index: number): number {
  const code: number = text.charCodeAt(index);
  const val: number = code < 128 ? B64U_LOOKUP[code] : -1;
  if (val < 0) throw new DecryptError("invalid base64url character");
  return val;
}

function trailingByteCount(rem: number): number {
  if (rem === 2) return 1;
  if (rem === 3) return 2;
  return 0;
}

function decodeTrailingBytes(text: string, rem: number, out: Uint8Array): void {
  const len: number = text.length;
  const outLen: number = out.length;
  if (rem === 2) {
    const first: number = decodeBase64Char(text, len - 2);
    const second: number = decodeBase64Char(text, len - 1);
    if ((second & 0x0f) !== 0) throw new DecryptError("non-canonical base64url trailing bits");
    out[outLen - 1] = (first << 2) | (second >>> 4);
  } else if (rem === 3) {
    const first: number = decodeBase64Char(text, len - 3);
    const second: number = decodeBase64Char(text, len - 2);
    const third: number = decodeBase64Char(text, len - 1);
    if ((third & 0x03) !== 0) throw new DecryptError("non-canonical base64url trailing bits");
    out[outLen - 2] = (first << 2) | (second >>> 4);
    out[outLen - 1] = ((second & 0x0f) << 4) | (third >>> 2);
  }
}

export function b64uEncode(bytes: Uint8Array): string {
  let out: string = "";
  let i: number = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const triple: number = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      B64U_ALPHABET[(triple >>> 18) & 63] +
      B64U_ALPHABET[(triple >>> 12) & 63] +
      B64U_ALPHABET[(triple >>> 6) & 63] +
      B64U_ALPHABET[triple & 63];
  }
  const rem: number = bytes.length - i;
  if (rem === 1) {
    const value: number = bytes[i];
    out += B64U_ALPHABET[(value >>> 2) & 63] + B64U_ALPHABET[(value << 4) & 63];
  } else if (rem === 2) {
    const pair: number = (bytes[i] << 8) | bytes[i + 1];
    out +=
      B64U_ALPHABET[(pair >>> 10) & 63] +
      B64U_ALPHABET[(pair >>> 4) & 63] +
      B64U_ALPHABET[(pair << 2) & 63];
  }
  return out;
}

export function b64uDecode(text: string): Uint8Array {
  if (typeof text !== "string") throw new DecryptError("base64url input must be a string");
  const len: number = text.length;
  if (len === 0) return new Uint8Array(0);
  const rem: number = len % 4;
  if (rem === 1) throw new DecryptError("invalid base64url length");

  const fullGroups: number = (len - rem) / 4;
  const outLen: number = fullGroups * 3 + trailingByteCount(rem);
  const out: Uint8Array = new Uint8Array(outLen);

  for (let i = 0; i < fullGroups; i++) {
    const src: number = i * 4;
    const dst: number = i * 3;
    const triple: number =
      (decodeBase64Char(text, src) << 18) |
      (decodeBase64Char(text, src + 1) << 12) |
      (decodeBase64Char(text, src + 2) << 6) |
      decodeBase64Char(text, src + 3);
    out[dst] = (triple >>> 16) & 0xff;
    out[dst + 1] = (triple >>> 8) & 0xff;
    out[dst + 2] = triple & 0xff;
  }

  decodeTrailingBytes(text, rem, out);
  return out;
}

export function constantTimeEqual(first: Uint8Array, second: Uint8Array): boolean {
  const len: number = Math.max(first.length, second.length);
  let diff: number = first.length ^ second.length;
  for (let i = 0; i < len; i++) {
    diff |= (first[i] ?? 0) ^ (second[i] ?? 0);
  }
  return diff === 0;
}

export async function generateEcdhKeyPair(): Promise<{
  privateKey: WebCryptoKey;
  publicRaw: Uint8Array;
}> {
  const pair = await globalThis.crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const raw: ArrayBuffer = await globalThis.crypto.subtle.exportKey("raw", pair.publicKey);
  return { privateKey: pair.privateKey, publicRaw: new Uint8Array(raw) };
}

export async function deriveDeviceKeyBytes(
  privateKey: WebCryptoKey,
  peerPublicRaw: Uint8Array,
  token: Uint8Array,
  deviceId: string,
): Promise<Uint8Array> {
  if (peerPublicRaw.byteLength !== P256_RAW_PUBLIC_BYTES || peerPublicRaw[0] !== 0x04) {
    throw new E2eError("peer public key must be a 65-byte uncompressed P-256 point");
  }
  if (token.byteLength !== PAIR_TOKEN_BYTES) {
    throw new E2eError("pairing token must be 32 bytes");
  }
  if (deviceId.length === 0) {
    throw new E2eError("deviceId must not be empty");
  }

  try {
    const peerKey: WebCryptoKey = await globalThis.crypto.subtle.importKey(
      "raw",
      toBufferSource(peerPublicRaw),
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
    const sharedBits: ArrayBuffer = await globalThis.crypto.subtle.deriveBits(
      { name: "ECDH", public: peerKey },
      privateKey,
      256,
    );
    const hkdfKey: WebCryptoKey = await globalThis.crypto.subtle.importKey(
      "raw",
      sharedBits,
      "HKDF",
      false,
      ["deriveBits"],
    );
    const derived: ArrayBuffer = await globalThis.crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: toBufferSource(token),
        info: encodeUtf8(`${HKDF_INFO_PREFIX}${deviceId}`),
      },
      hkdfKey,
      256,
    );
    return new Uint8Array(derived);
  } catch (err) {
    if (err instanceof E2eError) throw err;
    throw new E2eError("ECDH key derivation failed");
  }
}

export async function importAesKey(
  raw: Uint8Array,
  extractable: boolean = false,
): Promise<WebCryptoKey> {
  if (raw.byteLength !== AES_KEY_BYTES) {
    throw new E2eError(`AES-256-GCM key must be ${AES_KEY_BYTES} bytes`);
  }
  return globalThis.crypto.subtle.importKey(
    "raw",
    toBufferSource(raw),
    { name: "AES-GCM", length: 256 },
    extractable,
    ["encrypt", "decrypt"],
  );
}

export async function sasCode(
  tokenB64: string,
  pcPubB64: string,
  phonePubB64: string,
  deviceId: string,
): Promise<string> {
  const input: string = `${SAS_PREFIX}${tokenB64}|${pcPubB64}|${phonePubB64}|${deviceId}`;
  const digest: Uint8Array = new Uint8Array(
    await globalThis.crypto.subtle.digest("SHA-256", encodeUtf8(input)),
  );
  const bits: number = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0;
  let code: string = "";
  for (let i = 0; i < 6; i++) {
    const idx: number = (bits >>> (27 - i * 5)) & 0x1f;
    code += SAS_ALPHABET[idx];
    if (i === 2) code += "-";
  }
  return code;
}

function envelopeAad(
  deviceId: string,
  dir: EnvelopeDir,
  seq: number,
  timestamp: number,
): Uint8Array<ArrayBuffer> {
  return encodeUtf8(`v1|${deviceId}|${dir}|${seq}|${timestamp}`);
}

function streamAad(deviceId: string, streamId: string, seq: number): Uint8Array<ArrayBuffer> {
  return encodeUtf8(`v1|${deviceId}|s2c:stream:${streamId}|${seq}`);
}

function serializePayload(payload: unknown): Uint8Array<ArrayBuffer> {
  const json: string | undefined = JSON.stringify(payload);
  if (json === undefined) throw new E2eError("payload is not JSON-serializable");
  return encodeUtf8(json);
}

function parsePlaintext<T>(plaintext: ArrayBuffer): T {
  try {
    return JSON.parse(decoder.decode(new Uint8Array(plaintext))) as T;
  } catch {
    throw new DecryptError("decrypted payload is not valid UTF-8 JSON");
  }
}

function decodeNonceAndCiphertext(
  nonceText: string,
  ciphertextText: string,
  kind: string,
): { nonce: Uint8Array; ciphertext: Uint8Array } {
  const nonce: Uint8Array = b64uDecode(nonceText);
  if (nonce.byteLength !== GCM_NONCE_BYTES) {
    throw new DecryptError(`invalid ${kind} nonce length`);
  }
  const ciphertext: Uint8Array = b64uDecode(ciphertextText);
  if (ciphertext.byteLength < GCM_TAG_BYTES) {
    throw new DecryptError(`invalid ${kind} ciphertext length`);
  }
  return { nonce, ciphertext };
}

function validateEnvelope(env: E2eEnvelope): void {
  if (typeof env !== "object" || env === null) {
    throw new DecryptError("envelope must be an object");
  }
  if (env.version !== E2E_VERSION) {
    throw new DecryptError("unsupported envelope version");
  }
  if (typeof env.device_id !== "string" || env.device_id.length === 0) {
    throw new DecryptError("invalid envelope device_id");
  }
  if (!isPositiveSafeInt(env.seq)) {
    throw new DecryptError("invalid envelope sequence number");
  }
  if (typeof env.timestamp !== "number" || !Number.isFinite(env.timestamp)) {
    throw new DecryptError("invalid envelope timestamp");
  }
  if (typeof env.nonce !== "string" || typeof env.ciphertext !== "string") {
    throw new DecryptError("invalid envelope encoding");
  }
}

function validateStreamFrame(
  meta: { device_id: string; stream_id: string; expected_seq: number },
  frame: E2eStreamFrame,
): void {
  if (meta.device_id.length === 0) throw new E2eError("device_id must not be empty");
  if (meta.stream_id.length === 0) throw new E2eError("stream_id must not be empty");
  if (!isPositiveSafeInt(meta.expected_seq)) {
    throw new E2eError("expected_seq must be a positive safe integer");
  }
  if (typeof frame !== "object" || frame === null) {
    throw new DecryptError("stream frame must be an object");
  }
  if (frame.version !== E2E_VERSION) {
    throw new DecryptError("unsupported stream frame version");
  }
  if (!isPositiveSafeInt(frame.seq)) {
    throw new DecryptError("invalid stream frame sequence number");
  }
  if (typeof frame.nonce !== "string" || typeof frame.ciphertext !== "string") {
    throw new DecryptError("invalid stream frame encoding");
  }
  if (frame.seq !== meta.expected_seq) {
    throw new ReplayError(
      `stream sequence mismatch: expected ${meta.expected_seq}, got ${frame.seq}`,
    );
  }
}

async function decryptJson<T>(
  key: WebCryptoKey,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
  aad: Uint8Array<ArrayBuffer>,
  failureMessage: string,
): Promise<T> {
  let plaintext: ArrayBuffer;
  try {
    plaintext = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toBufferSource(nonce), additionalData: aad, tagLength: 128 },
      key,
      toBufferSource(ciphertext),
    );
  } catch {
    throw new DecryptError(failureMessage);
  }
  return parsePlaintext<T>(plaintext);
}

export async function sealEnvelope(
  key: WebCryptoKey,
  meta: { device_id: string; dir: EnvelopeDir; seq: number; ts: number },
  payload: unknown,
): Promise<E2eEnvelope> {
  if (meta.device_id.length === 0) throw new E2eError("device_id must not be empty");
  if (!isPositiveSafeInt(meta.seq)) throw new E2eError("seq must be a positive safe integer");
  if (!Number.isFinite(meta.ts)) throw new E2eError("ts must be a finite number");

  const nonce: Uint8Array<ArrayBuffer> = randomNonce();
  const aad: Uint8Array<ArrayBuffer> = envelopeAad(meta.device_id, meta.dir, meta.seq, meta.ts);
  const plaintext: Uint8Array<ArrayBuffer> = serializePayload(payload);
  const cipherBytes: ArrayBuffer = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 },
    key,
    plaintext,
  );

  return {
    version: E2E_VERSION,
    device_id: meta.device_id,
    seq: meta.seq,
    timestamp: meta.ts,
    nonce: b64uEncode(nonce),
    ciphertext: b64uEncode(new Uint8Array(cipherBytes)),
  };
}

export async function openEnvelope<T>(
  key: WebCryptoKey,
  dir: EnvelopeDir,
  env: E2eEnvelope,
): Promise<T> {
  validateEnvelope(env);
  const { nonce, ciphertext } = decodeNonceAndCiphertext(env.nonce, env.ciphertext, "envelope");
  const aad: Uint8Array<ArrayBuffer> = envelopeAad(env.device_id, dir, env.seq, env.timestamp);
  return decryptJson<T>(key, nonce, ciphertext, aad, "envelope decryption failed");
}

export async function sealStreamFrame(
  key: WebCryptoKey,
  meta: { device_id: string; stream_id: string; seq: number },
  payload: unknown,
): Promise<E2eStreamFrame> {
  if (meta.device_id.length === 0) throw new E2eError("device_id must not be empty");
  if (meta.stream_id.length === 0) throw new E2eError("stream_id must not be empty");
  if (!isPositiveSafeInt(meta.seq)) throw new E2eError("seq must be a positive safe integer");

  const nonce: Uint8Array<ArrayBuffer> = randomNonce();
  const aad: Uint8Array<ArrayBuffer> = streamAad(meta.device_id, meta.stream_id, meta.seq);
  const plaintext: Uint8Array<ArrayBuffer> = serializePayload(payload);
  const cipherBytes: ArrayBuffer = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 },
    key,
    plaintext,
  );

  return {
    version: E2E_VERSION,
    seq: meta.seq,
    nonce: b64uEncode(nonce),
    ciphertext: b64uEncode(new Uint8Array(cipherBytes)),
  };
}

export async function openStreamFrame<T>(
  key: WebCryptoKey,
  meta: { device_id: string; stream_id: string; expected_seq: number },
  frame: E2eStreamFrame,
): Promise<T> {
  validateStreamFrame(meta, frame);
  const { nonce, ciphertext } = decodeNonceAndCiphertext(
    frame.nonce,
    frame.ciphertext,
    "stream frame",
  );
  const aad: Uint8Array<ArrayBuffer> = streamAad(meta.device_id, meta.stream_id, frame.seq);
  return decryptJson<T>(key, nonce, ciphertext, aad, "stream frame decryption failed");
}

export class ReplayGuard {
  private readonly floor: number;
  private high: number;
  private mask: bigint;

  constructor(floor: number = 0) {
    if (!Number.isSafeInteger(floor) || floor < 0) {
      throw new E2eError("replay floor must be a non-negative safe integer");
    }
    this.floor = floor;
    this.high = floor;
    this.mask = 0n;
  }

  check(seq: number, timestamp: number, nowMs: number): void {
    if (!isPositiveSafeInt(seq)) {
      throw new ReplayError("sequence number must be a positive safe integer");
    }
    if (!Number.isFinite(timestamp) || !Number.isFinite(nowMs)) {
      throw new ReplayError("timestamp must be a finite number");
    }
    if (Math.abs(nowMs - timestamp) > CLOCK_SKEW_MS) {
      throw new ReplayError("envelope timestamp outside allowed clock skew");
    }
    if (seq <= this.floor) {
      throw new ReplayError("sequence number at or below persisted replay floor");
    }

    if (seq > this.high) {
      const diff: number = seq - this.high;
      this.high = seq;
      this.mask = diff >= REPLAY_WINDOW ? 1n : ((this.mask << BigInt(diff)) | 1n) & WINDOW_MASK;
      return;
    }

    const offset: number = this.high - seq;
    if (offset >= REPLAY_WINDOW) {
      throw new ReplayError("sequence number outside replay window");
    }
    const bit: bigint = 1n << BigInt(offset);
    if ((this.mask & bit) !== 0n) {
      throw new ReplayError("duplicate sequence number");
    }
    this.mask |= bit;
  }

  highest(): number {
    return this.high;
  }
}
