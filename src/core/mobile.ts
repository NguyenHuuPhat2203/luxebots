/**
 * Paired mobile device registry, single-use 300-second pairing ticket lifecycle, anti-replay
 * persistence, and live stream revocation for end-to-end encrypted mobile access.
 *
 * Device metadata (`id`, `name`, `sas`, `created_at`, `last_seen_at`, `replay_floor`) lives in
 * `<home>/mobile.json` (mode `0600`, written atomically). Per-device 256-bit AES-GCM keys live
 * exclusively in `core/secrets.ts` under `mobile.device_key:<device_id>` and are read at point
 * of use so revoking or dropping a secret takes effect immediately.
 */
import { randomBytes as nodeRandomBytes } from "node:crypto";
import { readJson, ValueError, writeJson } from "../std/compat.ts";
import {
  b64uDecode,
  b64uEncode,
  constantTimeEqual,
  DecryptError,
  deriveDeviceKeyBytes,
  E2eError,
  generateEcdhKeyPair,
  importAesKey,
  openEnvelope,
  ReplayGuard,
  sasCode,
  sealEnvelope,
  sealStreamFrame,
} from "../std/e2e.ts";
import { QrError, qrSvg } from "../std/qr.ts";
import type { Secrets } from "./secrets.ts";
import type {
  E2eEnvelope,
  E2eStreamFrame,
  MobileDeviceView,
  MobileStatus,
  PairingFinishBody,
  PairingFinishReply,
  PairingPayload,
  PairingStartBody,
} from "./wire.ts";

/** Lifetime of a single-use QR pairing ticket in seconds (5 minutes). */
export const PAIRING_TTL_S = 300;

/** Maximum failed `finishPairing` attempts before the active ticket is cancelled immediately. */
export const MAX_PAIR_ATTEMPTS = 5;

const PAIRING_TTL_MS = PAIRING_TTL_S * 1000;
const REPLAY_FLUSH_STEP = 64;
const DEVICE_KEY_PREFIX = "mobile.device_key:";
const PAIR_TOKEN_BYTES = 32;
const P256_RAW_PUBLIC_BYTES = 65;
const MAX_DEVICE_NAME_LEN = 64;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const utf8Encoder = new TextEncoder();

/** Portable Web Crypto AES-GCM key handle compatible with both Node 24 and browser lib types. */
export type DeviceKey = Awaited<ReturnType<typeof importAesKey>>;

/** Authentication failure for an unknown, revoked, or tampered mobile envelope (HTTP `401`). */
export class MobileAuthError extends Error {
  override name = "MobileAuthError";
}

/** Pairing validation, expiry, rate-limit, or configuration error (HTTP `400`/`409`). */
export class MobilePairError extends Error {
  override name = "MobilePairError";
}

/** Dependency injection options for `MobileDevices`. */
export interface MobileDevicesOptions {
  readonly file: string;
  readonly secrets: Secrets;
  readonly now?: () => number;
  readonly randomBytes?: (n: number) => Uint8Array;
}

interface StoredDevice {
  id: string;
  name: string;
  sas: string;
  created_at: number;
  last_seen_at: number | null;
  replay_floor: number;
}

interface StoredMobileFile {
  version: 1;
  public_url: string | null;
  devices: StoredDevice[];
}

interface PairingTicket {
  readonly id: string;
  readonly tokenBytes: Uint8Array;
  readonly privateKey: DeviceKey;
  readonly pcPubB64: string;
  readonly expiresAt: number;
  failedAttempts: number;
}

function secretName(deviceId: string): string {
  return `${DEVICE_KEY_PREFIX}${deviceId}`;
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function stripControlChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? " " : text[i];
  }
  return out;
}

function normalizeDeviceName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw).replace(/\s+/g, " ").trim().slice(0, MAX_DEVICE_NAME_LEN);
}

function sanitizeDeviceName(raw: unknown): string {
  return normalizeDeviceName(raw) || "Mobile device";
}

/**
 * Validates and normalizes a public computer URL or concrete mobile web origin.
 * Allows any `https://...` URL or loopback `http://localhost|127.0.0.1|[::1][:port]` for local
 * development, stripping trailing slashes and rejecting credentials, query strings, fragments,
 * wildcards, and non-loopback `http://`.
 */
export function validPublicUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "*") return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "" || url.origin === "null") return null;
  if (url.search !== "" || url.hash !== "") return null;
  const host = url.hostname.toLowerCase();
  if (!host) return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK_HOSTS.has(host))) {
    return null;
  }
  return url.toString().replace(/\/+$/, "");
}

/**
 * Registry of paired mobile devices, active single-use QR pairing ticket, per-device `ReplayGuard`
 * state, and open SSE stream `AbortController`s.
 */
export class MobileDevices {
  private readonly file: string;
  private readonly secrets: Secrets;
  private readonly now: () => number;
  private readonly randomBytes: (n: number) => Uint8Array;

  private publicUrlValue: string | null = null;
  private readonly devices = new Map<string, StoredDevice>();
  private readonly guards = new Map<string, ReplayGuard>();
  private readonly streams = new Map<string, Set<AbortController>>();
  private ticket: PairingTicket | null = null;
  private dirty = false;

  constructor(opts: MobileDevicesOptions) {
    this.file = opts.file;
    this.secrets = opts.secrets;
    this.now = opts.now ?? (() => Date.now());
    this.randomBytes = opts.randomBytes ?? ((n) => new Uint8Array(nodeRandomBytes(n)));
    this.load();
  }

  private load(): void {
    const raw = readJson<unknown>(this.file, null);
    if (raw === null) return;
    if (typeof raw !== "object" || Array.isArray(raw)) {
      throw new ValueError(`${this.file}: expected a JSON object`);
    }
    const obj = raw as Record<string, unknown>;
    this.publicUrlValue =
      typeof obj.public_url === "string" ? validPublicUrl(obj.public_url) : null;

    if (Array.isArray(obj.devices)) {
      for (const item of obj.devices) {
        if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
        const d = item as Record<string, unknown>;
        if (typeof d.id !== "string" || d.id.length === 0) continue;
        const floor =
          typeof d.replay_floor === "number" &&
          Number.isSafeInteger(d.replay_floor) &&
          d.replay_floor >= 0
            ? d.replay_floor
            : 0;
        const record: StoredDevice = {
          id: d.id,
          name: sanitizeDeviceName(d.name),
          sas: typeof d.sas === "string" ? d.sas : "",
          created_at:
            typeof d.created_at === "number" && Number.isFinite(d.created_at) ? d.created_at : 0,
          last_seen_at:
            typeof d.last_seen_at === "number" && Number.isFinite(d.last_seen_at)
              ? d.last_seen_at
              : null,
          replay_floor: floor,
        };
        this.devices.set(record.id, record);
        this.guards.set(record.id, new ReplayGuard(record.replay_floor));
      }
    }
  }

  /** Persists non-secret device metadata and replay floors atomically with mode `0600`. */
  private save(): void {
    const body: StoredMobileFile = {
      version: 1,
      public_url: this.publicUrlValue,
      devices: [...this.devices.values()].map((d) => ({
        id: d.id,
        name: d.name,
        sas: d.sas,
        created_at: d.created_at,
        last_seen_at: d.last_seen_at,
        replay_floor: d.replay_floor,
      })),
    };
    writeJson(this.file, body, { mode: 0o600 });
    this.dirty = false;
  }

  private clearTicket(): void {
    if (this.ticket) {
      this.ticket.tokenBytes.fill(0);
      this.ticket = null;
    }
  }

  private activeTicket(): PairingTicket | null {
    if (!this.ticket) return null;
    if (this.now() > this.ticket.expiresAt) {
      this.clearTicket();
      return null;
    }
    return this.ticket;
  }

  private nextDeviceId(): string {
    for (let attempt = 0; attempt < 4; attempt++) {
      const candidate = toHex(this.randomBytes(8));
      if (!this.devices.has(candidate)) return candidate;
    }
    return toHex(this.randomBytes(8));
  }

  /** Configured public HTTPS (or loopback) URL of this computer, or null when unset. */
  publicUrl(): string | null {
    return this.publicUrlValue;
  }

  /** Updates or clears the computer's public HTTPS URL and saves `mobile.json`. */
  setPublicUrl(raw: string | null): string | null {
    if (raw === null || raw.trim() === "") {
      this.publicUrlValue = null;
      this.save();
      return null;
    }
    const clean = validPublicUrl(raw);
    if (clean === null) {
      throw new MobilePairError(
        "public URL must be https://... or loopback http://localhost|127.0.0.1|[::1]",
      );
    }
    this.publicUrlValue = clean;
    this.save();
    return clean;
  }

  /** Safe status view for `GET /api/mobile` and `/mobile`; never contains keys or pairing tokens. */
  status(): MobileStatus {
    const ticket = this.activeTicket();
    return {
      public_url: this.publicUrlValue,
      devices: [...this.devices.values()].map(
        (d): MobileDeviceView => ({
          id: d.id,
          name: d.name,
          sas: d.sas,
          created_at: d.created_at,
          last_seen_at: d.last_seen_at,
        }),
      ),
      pairing_active: ticket !== null,
      pairing_expires_at: ticket ? ticket.expiresAt : null,
    };
  }

  /**
   * Starts a single-use 300-second pairing session and renders a pure SVG QR code encoding the
   * `#pair=` fragment payload for `mobileOrigin`.
   */
  async startPairing(mobileOrigin: string, host: string): Promise<PairingStartBody> {
    const url = this.publicUrlValue;
    if (!url) {
      throw new MobilePairError("set this computer's public HTTPS URL first");
    }
    const origin = validPublicUrl(mobileOrigin);
    if (!origin) {
      throw new MobilePairError("mobile origin must be a concrete https:// or loopback URL");
    }

    const cleanHost = typeof host === "string" && host.trim() !== "" ? host.trim() : "luxebots";
    const { privateKey, publicRaw } = await generateEcdhKeyPair();
    const ticketId = toHex(this.randomBytes(4));
    const tokenBytes = new Uint8Array(this.randomBytes(PAIR_TOKEN_BYTES));
    if (tokenBytes.byteLength !== PAIR_TOKEN_BYTES) {
      tokenBytes.fill(0);
      throw new MobilePairError("failed to generate pairing token");
    }

    const tokenB64 = b64uEncode(tokenBytes);
    const pcPubB64 = b64uEncode(publicRaw);
    const payload: PairingPayload = {
      v: 1,
      url,
      name: cleanHost,
      token: tokenB64,
      pub: pcPubB64,
    };
    const encoded = b64uEncode(utf8Encoder.encode(JSON.stringify(payload)));
    const pairUrl = `${origin}/#pair=${encoded}`;

    let svg: string;
    try {
      svg = qrSvg(pairUrl);
    } catch (err) {
      tokenBytes.fill(0);
      throw new MobilePairError(
        err instanceof QrError ? err.message : "failed to encode pairing QR code",
      );
    }

    this.clearTicket();
    const expiresAt = this.now() + PAIRING_TTL_MS;
    this.ticket = {
      id: ticketId,
      tokenBytes,
      privateKey,
      pcPubB64,
      expiresAt,
      failedAttempts: 0,
    };

    return {
      ticket_id: ticketId,
      expires_at: expiresAt,
      qr_svg: svg,
      pair_url: pairUrl,
    };
  }

  /**
   * Completes ECDH P-256 pairing against the active single-use ticket, stores the derived 256-bit
   * key exclusively in `Secrets`, persists non-secret metadata in `mobile.json`, and returns the
   * encrypted `s2c:confirm` envelope with the 6-character SAS verification code.
   */
  async finishPairing(req: PairingFinishBody, host: string): Promise<PairingFinishReply> {
    if (!this.ticket) {
      throw new MobilePairError("no active pairing ticket");
    }
    const ticket = this.ticket;
    if (this.now() > ticket.expiresAt) {
      this.clearTicket();
      throw new MobilePairError("pairing ticket expired");
    }
    if (typeof req !== "object" || req === null) {
      throw new MobilePairError("invalid pairing request");
    }

    let reqTokenBytes: Uint8Array | null = null;
    if (typeof req.token === "string") {
      try {
        reqTokenBytes = b64uDecode(req.token);
      } catch {
        reqTokenBytes = null;
      }
    }

    const tokenMatches =
      reqTokenBytes !== null && constantTimeEqual(reqTokenBytes, ticket.tokenBytes);
    reqTokenBytes?.fill(0);

    if (!tokenMatches) {
      ticket.failedAttempts += 1;
      if (ticket.failedAttempts >= MAX_PAIR_ATTEMPTS) {
        this.clearTicket();
      }
      throw new MobilePairError("invalid pairing token");
    }

    // Consume ticket atomically before any async work so the token can never be replayed.
    const tokenCopy = new Uint8Array(ticket.tokenBytes);
    const tokenB64 = b64uEncode(tokenCopy);
    const { privateKey, pcPubB64 } = ticket;
    this.clearTicket();

    try {
      if (req.v !== 1) {
        throw new MobilePairError("unsupported pairing protocol version");
      }
      if (typeof req.pub !== "string") {
        throw new MobilePairError("invalid phone public key");
      }
      let phonePubRaw: Uint8Array;
      try {
        phonePubRaw = b64uDecode(req.pub);
      } catch {
        throw new MobilePairError("invalid phone public key");
      }
      if (phonePubRaw.byteLength !== P256_RAW_PUBLIC_BYTES || phonePubRaw[0] !== 0x04) {
        throw new MobilePairError("invalid phone public key");
      }

      const deviceId = this.nextDeviceId();
      let rawKey: Uint8Array;
      try {
        rawKey = await deriveDeviceKeyBytes(privateKey, phonePubRaw, tokenCopy, deviceId);
      } catch (err) {
        throw new MobilePairError(err instanceof E2eError ? err.message : "key derivation failed");
      }

      try {
        const keyB64 = b64uEncode(rawKey);
        const aesKey = await importAesKey(rawKey, false);
        const sas = await sasCode(tokenB64, pcPubB64, req.pub, deviceId);
        const nowMs = this.now();
        const cleanHost = typeof host === "string" && host.trim() !== "" ? host.trim() : "luxebots";
        const deviceName = sanitizeDeviceName(req.device_name);

        const confirm = await sealEnvelope(
          aesKey,
          { device_id: deviceId, dir: "s2c:confirm", seq: 1, ts: nowMs },
          { ok: true, host: cleanHost, device_id: deviceId },
        );

        const record: StoredDevice = {
          id: deviceId,
          name: deviceName,
          sas,
          created_at: nowMs,
          last_seen_at: null,
          replay_floor: 0,
        };

        this.secrets.set(secretName(deviceId), keyB64);
        this.devices.set(deviceId, record);
        this.guards.set(deviceId, new ReplayGuard(0));
        try {
          this.save();
        } catch (err) {
          this.devices.delete(deviceId);
          this.guards.delete(deviceId);
          this.secrets.drop(secretName(deviceId));
          throw err;
        }

        return {
          v: 1,
          device_id: deviceId,
          host: cleanHost,
          sas,
          confirm,
        };
      } finally {
        rawKey.fill(0);
      }
    } finally {
      tokenCopy.fill(0);
    }
  }

  /**
   * Loads the device's AES-256-GCM key from `Secrets` at point of use, authenticates and decrypts
   * `env` BEFORE checking/mutating `ReplayGuard`, updates `last_seen_at`, and periodically
   * persists `replay_floor` every 64 sequence numbers.
   */
  async openDeviceEnvelope<T>(
    dir: "c2s:rpc" | "c2s:stream",
    env: E2eEnvelope,
  ): Promise<{ deviceId: string; key: DeviceKey; seq: number; payload: T }> {
    if (
      typeof env !== "object" ||
      env === null ||
      typeof env.device_id !== "string" ||
      env.device_id.length === 0
    ) {
      throw new MobileAuthError("unknown or revoked device");
    }

    const device = this.devices.get(env.device_id);
    const keyB64 = this.secrets.get(secretName(env.device_id));
    if (!device || keyB64 === null) {
      throw new MobileAuthError("unknown or revoked device");
    }

    let key: DeviceKey;
    let rawKey: Uint8Array | null = null;
    try {
      rawKey = b64uDecode(keyB64);
      key = await importAesKey(rawKey, false);
    } catch {
      throw new MobileAuthError("unknown or revoked device");
    } finally {
      rawKey?.fill(0);
    }

    let payload: T;
    try {
      payload = await openEnvelope<T>(key, dir, env);
    } catch (err) {
      if (err instanceof DecryptError || err instanceof E2eError) {
        throw new MobileAuthError("decryption failed");
      }
      throw err;
    }

    // Re-check device and secret after awaiting decryption in case revoke() ran concurrently.
    const currentDevice = this.devices.get(env.device_id);
    if (!currentDevice || !this.secrets.has(secretName(env.device_id))) {
      throw new MobileAuthError("unknown or revoked device");
    }

    let guard = this.guards.get(currentDevice.id);
    if (!guard) {
      guard = new ReplayGuard(currentDevice.replay_floor);
      this.guards.set(currentDevice.id, guard);
    }

    const nowMs = this.now();
    guard.check(env.seq, env.ts, nowMs);

    currentDevice.last_seen_at = nowMs;
    this.dirty = true;

    const highest = guard.highest();
    if (highest >= currentDevice.replay_floor + REPLAY_FLUSH_STEP) {
      currentDevice.replay_floor = highest;
      this.save();
    }

    return {
      deviceId: currentDevice.id,
      key,
      seq: env.seq,
      payload,
    };
  }

  /** Encrypts a server-to-client RPC response envelope for `deviceId`. */
  sealDeviceRpc(
    deviceId: string,
    key: DeviceKey,
    seq: number,
    payload: unknown,
  ): Promise<E2eEnvelope> {
    return sealEnvelope(key, { device_id: deviceId, dir: "s2c:rpc", seq, ts: this.now() }, payload);
  }

  /** Encrypts a single server-to-client SSE stream frame for `deviceId` and `streamId`. */
  sealDeviceStream(
    deviceId: string,
    key: DeviceKey,
    streamId: string,
    seq: number,
    payload: unknown,
  ): Promise<E2eStreamFrame> {
    return sealStreamFrame(key, { device_id: deviceId, stream_id: streamId, seq }, payload);
  }

  /**
   * Registers an active SSE stream controller under `deviceId` so `revoke(deviceId)` or
   * `closeAllStreams()` aborts it immediately. Returns an idempotent unregister callback.
   */
  registerStream(deviceId: string, controller: AbortController): () => void {
    if (!this.devices.has(deviceId) || !this.secrets.has(secretName(deviceId))) {
      controller.abort();
      return () => {};
    }
    let active = this.streams.get(deviceId);
    if (!active) {
      active = new Set();
      this.streams.set(deviceId, active);
    }
    active.add(controller);

    return () => {
      const current = this.streams.get(deviceId);
      if (!current) return;
      current.delete(controller);
      if (current.size === 0) this.streams.delete(deviceId);
    };
  }

  /**
   * Revokes `deviceId`: immediately aborts all open streams for it, drops its secret key from
   * `Secrets`, deletes its `ReplayGuard` and metadata, and persists `mobile.json`.
   */
  revoke(deviceId: string): boolean {
    const active = this.streams.get(deviceId);
    if (active) {
      this.streams.delete(deviceId);
      for (const controller of [...active]) controller.abort();
    }
    const droppedSecret = this.secrets.drop(secretName(deviceId));
    this.guards.delete(deviceId);
    const hadDevice = this.devices.delete(deviceId);
    if (hadDevice) this.save();
    return hadDevice || droppedSecret;
  }

  /** Renames a paired device and saves `mobile.json`; returns false when `deviceId` is unknown. */
  rename(deviceId: string, name: string): boolean {
    const device = this.devices.get(deviceId);
    if (!device) return false;
    const clean = normalizeDeviceName(name);
    if (!clean) {
      throw new MobilePairError("device name must not be empty");
    }
    device.name = clean;
    this.save();
    return true;
  }

  /** Flushes all advanced `replay_floor` values and `last_seen_at` timestamps to `mobile.json`. */
  flushReplayFloors(): void {
    let changed = this.dirty;
    for (const device of this.devices.values()) {
      const guard = this.guards.get(device.id);
      if (guard && guard.highest() > device.replay_floor) {
        device.replay_floor = guard.highest();
        changed = true;
      }
    }
    if (changed) this.save();
  }

  /** Aborts every active mobile SSE stream across all devices (used on server shutdown). */
  closeAllStreams(): void {
    const all = [...this.streams.values()];
    this.streams.clear();
    for (const set of all) {
      for (const controller of [...set]) controller.abort();
    }
  }
}
