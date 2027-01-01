/**
 * Shared pure Web Crypto E2E encryption module for Node 24 (`src/`) and browser PWA (`mobile/src/`).
 * Uses only standard Web Crypto (`globalThis.crypto.subtle`, `globalThis.crypto.getRandomValues`)
 * with zero `node:*` imports and zero `Buffer` usage so both runtimes execute identical code.
 */
import type { E2eEnvelope, E2eStreamFrame } from "../core/wire.ts";

/** Wire protocol version for E2E envelopes and stream frames. */
export const E2E_VERSION = 1 as const;

/** Maximum allowed clock skew between sender envelope timestamp and verifier clock (5 minutes). */
export const CLOCK_SKEW_MS = 300_000;

/** Sliding anti-replay window size in sequence slots. */
export const REPLAY_WINDOW = 128;

const B64U_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64U_LOOKUP = (() => {
  const table = new Int8Array(128).fill(-1);
  for (let i = 0; i < B64U_ALPHABET.length; i++) {
    table[B64U_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

// Unambiguous 32-character alphabet (omits 0/O and 1/I) for 6-character SAS verification codes.
const SAS_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const AES_KEY_BYTES = 32;
const GCM_NONCE_BYTES = 12;
const GCM_TAG_BYTES = 16;
const P256_RAW_PUBLIC_BYTES = 65;
const PAIR_TOKEN_BYTES = 32;
const HKDF_INFO_PREFIX = "luxebots-mobile-e2e-v1|";
const SAS_PREFIX = "luxebots-sas-v1|";
const WINDOW_MASK = (1n << BigInt(REPLAY_WINDOW)) - 1n;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** Base error for E2E cryptographic validation and setup failures. */
export class E2eError extends Error {
  override name = "E2eError";
}

/** Envelope or stream frame failed authentication, format validation, or JSON decoding. */
export class DecryptError extends E2eError {
  override name = "DecryptError";
}

/** Envelope or stream frame failed sequence, replay window, floor, or clock-skew checks. */
export class ReplayError extends E2eError {
  override name = "ReplayError";
}

/** Direction tag bound into AES-GCM AAD to prevent cross-context envelope reflection. */
export type EnvelopeDir = "c2s:rpc" | "s2c:rpc" | "c2s:stream" | "s2c:confirm";

/** Portable Web Crypto key type resolving to `webcrypto.CryptoKey` under Node and DOM `CryptoKey` in browsers. */
type WebCryptoKey = Awaited<ReturnType<typeof globalThis.crypto.subtle.importKey>>;

/** Copies `bytes` into a fresh `ArrayBuffer`-backed `Uint8Array` for Web Crypto `BufferSource`. */
function toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function encodeUtf8(text: string): Uint8Array<ArrayBuffer> {
  return toBufferSource(encoder.encode(text));
}

function randomNonce(): Uint8Array<ArrayBuffer> {
  const nonce = new Uint8Array(GCM_NONCE_BYTES);
  globalThis.crypto.getRandomValues(nonce);
  return nonce;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

/** Encodes bytes as unpadded RFC 4648 base64url. */
export function b64uEncode(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      B64U_ALPHABET[(n >>> 18) & 63] +
      B64U_ALPHABET[(n >>> 12) & 63] +
      B64U_ALPHABET[(n >>> 6) & 63] +
      B64U_ALPHABET[n & 63];
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i];
    out += B64U_ALPHABET[(n >>> 2) & 63] + B64U_ALPHABET[(n << 4) & 63];
  } else if (rem === 2) {
    const n = (bytes[i] << 8) | bytes[i + 1];
    out +=
      B64U_ALPHABET[(n >>> 10) & 63] + B64U_ALPHABET[(n >>> 4) & 63] + B64U_ALPHABET[(n << 2) & 63];
  }
  return out;
}

/** Strictly decodes unpadded RFC 4648 base64url text, rejecting padding, non-alphabet chars, and non-canonical trailing bits. */
export function b64uDecode(text: string): Uint8Array {
  if (typeof text !== "string") throw new DecryptError("base64url input must be a string");
  const len = text.length;
  if (len === 0) return new Uint8Array(0);
  const rem = len % 4;
  if (rem === 1) throw new DecryptError("invalid base64url length");

  const decodeChar = (idx: number): number => {
    const code = text.charCodeAt(idx);
    const val = code < 128 ? B64U_LOOKUP[code] : -1;
    if (val < 0) throw new DecryptError("invalid base64url character");
    return val;
  };

  const fullGroups = (len - rem) / 4;
  const outLen = fullGroups * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0);
  const out = new Uint8Array(outLen);

  for (let i = 0; i < fullGroups; i++) {
    const s = i * 4;
    const d = i * 3;
    const n =
      (decodeChar(s) << 18) |
      (decodeChar(s + 1) << 12) |
      (decodeChar(s + 2) << 6) |
      decodeChar(s + 3);
    out[d] = (n >>> 16) & 0xff;
    out[d + 1] = (n >>> 8) & 0xff;
    out[d + 2] = n & 0xff;
  }

  if (rem === 2) {
    const a = decodeChar(len - 2);
    const b = decodeChar(len - 1);
    if ((b & 0x0f) !== 0) throw new DecryptError("non-canonical base64url trailing bits");
    out[outLen - 1] = (a << 2) | (b >>> 4);
  } else if (rem === 3) {
    const a = decodeChar(len - 3);
    const b = decodeChar(len - 2);
    const c = decodeChar(len - 1);
    if ((c & 0x03) !== 0) throw new DecryptError("non-canonical base64url trailing bits");
    out[outLen - 2] = (a << 2) | (b >>> 4);
    out[outLen - 1] = ((b & 0x0f) << 4) | (c >>> 2);
  }

  return out;
}

/** Compares two byte arrays without early exit on content mismatch. */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/** Generates an ephemeral ECDH P-256 keypair and exports its 65-byte uncompressed raw public key. */
export async function generateEcdhKeyPair(): Promise<{
  privateKey: WebCryptoKey;
  publicRaw: Uint8Array;
}> {
  const pair = await globalThis.crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const raw = await globalThis.crypto.subtle.exportKey("raw", pair.publicKey);
  return { privateKey: pair.privateKey, publicRaw: new Uint8Array(raw) };
}

/** Derives a 32-byte per-device key via ECDH P-256 + HKDF-SHA256 bound to `token` and `deviceId`. */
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
    const peerKey = await globalThis.crypto.subtle.importKey(
      "raw",
      toBufferSource(peerPublicRaw),
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
    const sharedBits = await globalThis.crypto.subtle.deriveBits(
      { name: "ECDH", public: peerKey },
      privateKey,
      256,
    );
    const hkdfKey = await globalThis.crypto.subtle.importKey("raw", sharedBits, "HKDF", false, [
      "deriveBits",
    ]);
    const derived = await globalThis.crypto.subtle.deriveBits(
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

/** Imports a raw 32-byte key into an AES-256-GCM `CryptoKey` (non-extractable by default). */
export async function importAesKey(raw: Uint8Array, extractable = false): Promise<WebCryptoKey> {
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

/** Computes a 6-character Crockford-32 Short Authentication String (`XXX-XXX`) over pairing inputs. */
export async function sasCode(
  tokenB64: string,
  pcPubB64: string,
  phonePubB64: string,
  deviceId: string,
): Promise<string> {
  const input = `${SAS_PREFIX}${tokenB64}|${pcPubB64}|${phonePubB64}|${deviceId}`;
  const digest = new Uint8Array(
    await globalThis.crypto.subtle.digest("SHA-256", encodeUtf8(input)),
  );
  const bits = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0;
  let code = "";
  for (let i = 0; i < 6; i++) {
    const idx = (bits >>> (27 - i * 5)) & 0x1f;
    code += SAS_ALPHABET[idx];
    if (i === 2) code += "-";
  }
  return code;
}

function envelopeAad(
  deviceId: string,
  dir: EnvelopeDir,
  seq: number,
  ts: number,
): Uint8Array<ArrayBuffer> {
  return encodeUtf8(`v1|${deviceId}|${dir}|${seq}|${ts}`);
}

function streamAad(deviceId: string, streamId: string, seq: number): Uint8Array<ArrayBuffer> {
  return encodeUtf8(`v1|${deviceId}|s2c:stream:${streamId}|${seq}`);
}

function serializePayload(payload: unknown): Uint8Array<ArrayBuffer> {
  const json = JSON.stringify(payload);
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

/** Encrypts a JSON-serializable payload into an AES-256-GCM `E2eEnvelope` bound to metadata AAD. */
export async function sealEnvelope(
  key: WebCryptoKey,
  meta: { device_id: string; dir: EnvelopeDir; seq: number; ts: number },
  payload: unknown,
): Promise<E2eEnvelope> {
  if (meta.device_id.length === 0) throw new E2eError("device_id must not be empty");
  if (!isPositiveSafeInt(meta.seq)) throw new E2eError("seq must be a positive safe integer");
  if (!Number.isFinite(meta.ts)) throw new E2eError("ts must be a finite number");

  const nonce = randomNonce();
  const aad = envelopeAad(meta.device_id, meta.dir, meta.seq, meta.ts);
  const plaintext = serializePayload(payload);
  const ct = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 },
    key,
    plaintext,
  );

  return {
    v: E2E_VERSION,
    device_id: meta.device_id,
    seq: meta.seq,
    ts: meta.ts,
    nonce: b64uEncode(nonce),
    ct: b64uEncode(new Uint8Array(ct)),
  };
}

/** Verifies and decrypts an `E2eEnvelope`, throwing `DecryptError` on any format, AAD, tag, or JSON failure. */
export async function openEnvelope<T>(
  key: WebCryptoKey,
  dir: EnvelopeDir,
  env: E2eEnvelope,
): Promise<T> {
  if (typeof env !== "object" || env === null) {
    throw new DecryptError("envelope must be an object");
  }
  if (env.v !== E2E_VERSION) {
    throw new DecryptError("unsupported envelope version");
  }
  if (typeof env.device_id !== "string" || env.device_id.length === 0) {
    throw new DecryptError("invalid envelope device_id");
  }
  if (!isPositiveSafeInt(env.seq)) {
    throw new DecryptError("invalid envelope sequence number");
  }
  if (typeof env.ts !== "number" || !Number.isFinite(env.ts)) {
    throw new DecryptError("invalid envelope timestamp");
  }
  if (typeof env.nonce !== "string" || typeof env.ct !== "string") {
    throw new DecryptError("invalid envelope encoding");
  }

  const nonce = b64uDecode(env.nonce);
  if (nonce.byteLength !== GCM_NONCE_BYTES) {
    throw new DecryptError("invalid envelope nonce length");
  }
  const ct = b64uDecode(env.ct);
  if (ct.byteLength < GCM_TAG_BYTES) {
    throw new DecryptError("invalid envelope ciphertext length");
  }

  const aad = envelopeAad(env.device_id, dir, env.seq, env.ts);
  let plaintext: ArrayBuffer;
  try {
    plaintext = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toBufferSource(nonce), additionalData: aad, tagLength: 128 },
      key,
      toBufferSource(ct),
    );
  } catch {
    throw new DecryptError("envelope decryption failed");
  }

  return parsePlaintext<T>(plaintext);
}

/** Encrypts a stream event payload into an `E2eStreamFrame` bound to `device_id`, `stream_id`, and `seq`. */
export async function sealStreamFrame(
  key: WebCryptoKey,
  meta: { device_id: string; stream_id: string; seq: number },
  payload: unknown,
): Promise<E2eStreamFrame> {
  if (meta.device_id.length === 0) throw new E2eError("device_id must not be empty");
  if (meta.stream_id.length === 0) throw new E2eError("stream_id must not be empty");
  if (!isPositiveSafeInt(meta.seq)) throw new E2eError("seq must be a positive safe integer");

  const nonce = randomNonce();
  const aad = streamAad(meta.device_id, meta.stream_id, meta.seq);
  const plaintext = serializePayload(payload);
  const ct = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 },
    key,
    plaintext,
  );

  return {
    v: E2E_VERSION,
    seq: meta.seq,
    nonce: b64uEncode(nonce),
    ct: b64uEncode(new Uint8Array(ct)),
  };
}

/**
 * Verifies strict monotonic sequence (`frame.seq === expected_seq`) and decrypts an `E2eStreamFrame`.
 * Throws `ReplayError` on sequence mismatch and `DecryptError` on format, AAD, tag, or JSON failure.
 */
export async function openStreamFrame<T>(
  key: WebCryptoKey,
  meta: { device_id: string; stream_id: string; expected_seq: number },
  frame: E2eStreamFrame,
): Promise<T> {
  if (meta.device_id.length === 0) throw new E2eError("device_id must not be empty");
  if (meta.stream_id.length === 0) throw new E2eError("stream_id must not be empty");
  if (!isPositiveSafeInt(meta.expected_seq)) {
    throw new E2eError("expected_seq must be a positive safe integer");
  }
  if (typeof frame !== "object" || frame === null) {
    throw new DecryptError("stream frame must be an object");
  }
  if (frame.v !== E2E_VERSION) {
    throw new DecryptError("unsupported stream frame version");
  }
  if (!isPositiveSafeInt(frame.seq)) {
    throw new DecryptError("invalid stream frame sequence number");
  }
  if (typeof frame.nonce !== "string" || typeof frame.ct !== "string") {
    throw new DecryptError("invalid stream frame encoding");
  }
  if (frame.seq !== meta.expected_seq) {
    throw new ReplayError(
      `stream sequence mismatch: expected ${meta.expected_seq}, got ${frame.seq}`,
    );
  }

  const nonce = b64uDecode(frame.nonce);
  if (nonce.byteLength !== GCM_NONCE_BYTES) {
    throw new DecryptError("invalid stream frame nonce length");
  }
  const ct = b64uDecode(frame.ct);
  if (ct.byteLength < GCM_TAG_BYTES) {
    throw new DecryptError("invalid stream frame ciphertext length");
  }

  const aad = streamAad(meta.device_id, meta.stream_id, frame.seq);
  let plaintext: ArrayBuffer;
  try {
    plaintext = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toBufferSource(nonce), additionalData: aad, tagLength: 128 },
      key,
      toBufferSource(ct),
    );
  } catch {
    throw new DecryptError("stream frame decryption failed");
  }

  return parsePlaintext<T>(plaintext);
}

/**
 * Sliding 128-slot anti-replay guard with persisted restart floor and +/- 5-minute clock-skew check.
 * State updates only when every check passes.
 */
export class ReplayGuard {
  private readonly floor: number;
  private high: number;
  private mask: bigint;

  constructor(floor = 0) {
    if (!Number.isSafeInteger(floor) || floor < 0) {
      throw new E2eError("replay floor must be a non-negative safe integer");
    }
    this.floor = floor;
    this.high = floor;
    this.mask = 0n;
  }

  /** Validates `(seq, ts)` against `nowMs`, throwing `ReplayError` without mutating state on failure. */
  check(seq: number, ts: number, nowMs: number): void {
    if (!isPositiveSafeInt(seq)) {
      throw new ReplayError("sequence number must be a positive safe integer");
    }
    if (!Number.isFinite(ts) || !Number.isFinite(nowMs)) {
      throw new ReplayError("timestamp must be a finite number");
    }
    if (Math.abs(nowMs - ts) > CLOCK_SKEW_MS) {
      throw new ReplayError("envelope timestamp outside allowed clock skew");
    }
    if (seq <= this.floor) {
      throw new ReplayError("sequence number at or below persisted replay floor");
    }

    if (seq > this.high) {
      const diff = seq - this.high;
      this.high = seq;
      if (diff >= REPLAY_WINDOW) {
        this.mask = 1n;
      } else {
        this.mask = ((this.mask << BigInt(diff)) | 1n) & WINDOW_MASK;
      }
      return;
    }

    const offset = this.high - seq;
    if (offset >= REPLAY_WINDOW) {
      throw new ReplayError("sequence number outside replay window");
    }
    const bit = 1n << BigInt(offset);
    if ((this.mask & bit) !== 0n) {
      throw new ReplayError("duplicate sequence number");
    }
    this.mask |= bit;
  }

  /** Highest accepted sequence number (or persisted `floor` before any new sequence is accepted). */
  highest(): number {
    return this.high;
  }
}
