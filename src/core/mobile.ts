import { randomBytes as nodeRandomBytes } from "node:crypto";
import { InvalidValueError } from "../std/errors.ts";
import { readJson, writeJson } from "../std/files.ts";
import { QrError, qrSvg } from "../std/qr.ts";
import { isRecord } from "../std/values.ts";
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
} from "./e2e.ts";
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

export const PAIRING_TTL_S: number = 300;
export const MAX_PAIR_ATTEMPTS: number = 5;

const PAIRING_TTL_MS: number = PAIRING_TTL_S * 1000;
const REPLAY_FLUSH_STEP: number = 64;
const DEVICE_KEY_PREFIX: string = "mobile.device_key:";
const PAIR_TOKEN_BYTES: number = 32;
const P256_RAW_PUBLIC_BYTES: number = 65;
const MAX_DEVICE_NAME_LEN: number = 64;
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const utf8Encoder: InstanceType<typeof TextEncoder> = new TextEncoder();

export type DeviceKey = Awaited<ReturnType<typeof importAesKey>>;

export class MobileAuthError extends Error {
  override name: string = "MobileAuthError";
}

export class MobilePairError extends Error {
  override name: string = "MobilePairError";
}

export interface MobileDevicesOptions {
  readonly file: string;
  readonly secrets: Secrets;
  readonly now?: () => number;
  readonly randomBytes?: (size: number) => Uint8Array;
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

interface ConsumedTicket {
  readonly tokenCopy: Uint8Array;
  readonly privateKey: DeviceKey;
  readonly pcPubB64: string;
}

function secretName(deviceId: string): string {
  return `${DEVICE_KEY_PREFIX}${deviceId}`;
}

function toHex(bytes: Uint8Array): string {
  let out: string = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function stripControlChars(text: string): string {
  let out: string = "";
  for (let i = 0; i < text.length; i++) {
    const code: number = text.charCodeAt(i);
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

function cleanHostName(host: string): string {
  return typeof host === "string" && host.trim() !== "" ? host.trim() : "luxebots";
}

function nonNegativeSafeInt(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function finiteOrFallback<T>(value: unknown, fallback: T): number | T {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function parseStoredDevice(item: unknown): StoredDevice | null {
  if (!isRecord(item)) return null;
  if (typeof item.id !== "string" || item.id.length === 0) return null;
  return {
    id: item.id,
    name: sanitizeDeviceName(item.name),
    sas: typeof item.sas === "string" ? item.sas : "",
    created_at: finiteOrFallback(item.created_at, 0),
    last_seen_at: finiteOrFallback(item.last_seen_at, null),
    replay_floor: nonNegativeSafeInt(item.replay_floor),
  };
}

function decodeOptionalToken(rawToken: unknown): Uint8Array | null {
  if (typeof rawToken !== "string") return null;
  try {
    return b64uDecode(rawToken);
  } catch {
    return null;
  }
}

function parsePhonePublicKey(rawPub: unknown): Uint8Array {
  if (typeof rawPub !== "string") {
    throw new MobilePairError("invalid phone public key");
  }
  let phonePubRaw: Uint8Array;
  try {
    phonePubRaw = b64uDecode(rawPub);
  } catch {
    throw new MobilePairError("invalid phone public key");
  }
  if (phonePubRaw.byteLength !== P256_RAW_PUBLIC_BYTES || phonePubRaw[0] !== 0x04) {
    throw new MobilePairError("invalid phone public key");
  }
  return phonePubRaw;
}

export function validPublicUrl(raw: string): string | null {
  const trimmed: string = raw.trim();
  if (trimmed === "" || trimmed === "*") return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "" || url.origin === "null") return null;
  if (url.search !== "" || url.hash !== "") return null;
  const host: string = url.hostname.toLowerCase();
  if (!host) return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK_HOSTS.has(host))) {
    return null;
  }
  return url.toString().replace(/\/+$/, "");
}

export class MobileDevices {
  private readonly file: string;
  private readonly secrets: Secrets;
  private readonly now: () => number;
  private readonly randomBytes: (size: number) => Uint8Array;

  private publicUrlValue: string | null = null;
  private readonly devices: Map<string, StoredDevice> = new Map();
  private readonly guards: Map<string, ReplayGuard> = new Map();
  private readonly streams: Map<string, Set<AbortController>> = new Map();
  private ticket: PairingTicket | null = null;
  private dirty: boolean = false;

  constructor(opts: MobileDevicesOptions) {
    this.file = opts.file;
    this.secrets = opts.secrets;
    this.now = opts.now ?? ((): number => Date.now());
    this.randomBytes =
      opts.randomBytes ?? ((size: number): Uint8Array => new Uint8Array(nodeRandomBytes(size)));
    this.load();
  }

  private load(): void {
    const raw: unknown = readJson<unknown>(this.file, null);
    if (raw === null) return;
    if (!isRecord(raw)) {
      throw new InvalidValueError(`${this.file}: expected a JSON object`);
    }
    this.publicUrlValue =
      typeof raw.public_url === "string" ? validPublicUrl(raw.public_url) : null;
    if (!Array.isArray(raw.devices)) return;
    for (const item of raw.devices) {
      const record: StoredDevice | null = parseStoredDevice(item);
      if (record === null) continue;
      this.devices.set(record.id, record);
      this.guards.set(record.id, new ReplayGuard(record.replay_floor));
    }
  }

  private save(): void {
    const body: StoredMobileFile = {
      version: 1,
      public_url: this.publicUrlValue,
      devices: [...this.devices.values()].map(
        (device): StoredDevice => ({
          id: device.id,
          name: device.name,
          sas: device.sas,
          created_at: device.created_at,
          last_seen_at: device.last_seen_at,
          replay_floor: device.replay_floor,
        }),
      ),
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
      const candidate: string = toHex(this.randomBytes(8));
      if (!this.devices.has(candidate)) return candidate;
    }
    return toHex(this.randomBytes(8));
  }

  publicUrl(): string | null {
    return this.publicUrlValue;
  }

  setPublicUrl(raw: string | null): string | null {
    if (raw === null || raw.trim() === "") {
      this.publicUrlValue = null;
      this.save();
      return null;
    }
    const clean: string | null = validPublicUrl(raw);
    if (clean === null) {
      throw new MobilePairError(
        "public URL must be https://... or loopback http://localhost|127.0.0.1|[::1]",
      );
    }
    this.publicUrlValue = clean;
    this.save();
    return clean;
  }

  status(): MobileStatus {
    const ticket: PairingTicket | null = this.activeTicket();
    return {
      public_url: this.publicUrlValue,
      devices: [...this.devices.values()].map(
        (device): MobileDeviceView => ({
          id: device.id,
          name: device.name,
          sas: device.sas,
          created_at: device.created_at,
          last_seen_at: device.last_seen_at,
        }),
      ),
      pairing_active: ticket !== null,
      pairing_expires_at: ticket ? ticket.expiresAt : null,
    };
  }

  async startPairing(mobileOrigin: string, host: string): Promise<PairingStartBody> {
    const url: string | null = this.publicUrlValue;
    if (!url) throw new MobilePairError("set this computer's public HTTPS URL first");
    const origin: string | null = validPublicUrl(mobileOrigin);
    if (!origin) {
      throw new MobilePairError("mobile origin must be a concrete https:// or loopback URL");
    }

    const { privateKey, publicRaw } = await generateEcdhKeyPair();
    const ticketId: string = toHex(this.randomBytes(4));
    const tokenBytes: Uint8Array = new Uint8Array(this.randomBytes(PAIR_TOKEN_BYTES));
    if (tokenBytes.byteLength !== PAIR_TOKEN_BYTES) {
      tokenBytes.fill(0);
      throw new MobilePairError("failed to generate pairing token");
    }

    const pcPubB64: string = b64uEncode(publicRaw);
    const payload: PairingPayload = {
      version: 1,
      url,
      name: cleanHostName(host),
      token: b64uEncode(tokenBytes),
      pub: pcPubB64,
    };
    const encoded: string = b64uEncode(utf8Encoder.encode(JSON.stringify(payload)));
    const pairUrl: string = `${origin}/#pair=${encoded}`;
    const svg: string = this.renderPairQr(pairUrl, tokenBytes);

    this.clearTicket();
    const expiresAt: number = this.now() + PAIRING_TTL_MS;
    this.ticket = {
      id: ticketId,
      tokenBytes,
      privateKey,
      pcPubB64,
      expiresAt,
      failedAttempts: 0,
    };

    return { ticket_id: ticketId, expires_at: expiresAt, qr_svg: svg, pair_url: pairUrl };
  }

  private renderPairQr(pairUrl: string, tokenBytes: Uint8Array): string {
    try {
      return qrSvg(pairUrl);
    } catch (err) {
      tokenBytes.fill(0);
      throw new MobilePairError(
        err instanceof QrError ? err.message : "failed to encode pairing QR code",
      );
    }
  }

  private consumeTicket(req: PairingFinishBody): ConsumedTicket {
    if (!this.ticket) throw new MobilePairError("no active pairing ticket");
    const ticket: PairingTicket = this.ticket;
    if (this.now() > ticket.expiresAt) {
      this.clearTicket();
      throw new MobilePairError("pairing ticket expired");
    }
    if (typeof req !== "object" || req === null) {
      throw new MobilePairError("invalid pairing request");
    }

    const reqTokenBytes: Uint8Array | null = decodeOptionalToken(req.token);
    const tokenMatches: boolean =
      reqTokenBytes !== null && constantTimeEqual(reqTokenBytes, ticket.tokenBytes);
    reqTokenBytes?.fill(0);

    if (!tokenMatches) {
      ticket.failedAttempts += 1;
      if (ticket.failedAttempts >= MAX_PAIR_ATTEMPTS) this.clearTicket();
      throw new MobilePairError("invalid pairing token");
    }

    const tokenCopy: Uint8Array = new Uint8Array(ticket.tokenBytes);
    const { privateKey, pcPubB64 } = ticket;
    this.clearTicket();
    return { tokenCopy, privateKey, pcPubB64 };
  }

  private async persistPairedDevice(
    deviceId: string,
    rawKey: Uint8Array,
    sas: string,
    deviceName: string,
    host: string,
  ): Promise<PairingFinishReply> {
    const keyB64: string = b64uEncode(rawKey);
    const aesKey: DeviceKey = await importAesKey(rawKey, false);
    const nowMs: number = this.now();
    const cleanHost: string = cleanHostName(host);
    const confirm: E2eEnvelope = await sealEnvelope(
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

    return { version: 1, device_id: deviceId, host: cleanHost, sas, confirm };
  }

  async finishPairing(req: PairingFinishBody, host: string): Promise<PairingFinishReply> {
    const { tokenCopy, privateKey, pcPubB64 } = this.consumeTicket(req);
    try {
      if (req.version !== 1) {
        throw new MobilePairError("unsupported pairing protocol version");
      }
      const phonePubRaw: Uint8Array = parsePhonePublicKey(req.pub);
      const deviceId: string = this.nextDeviceId();
      let rawKey: Uint8Array;
      try {
        rawKey = await deriveDeviceKeyBytes(privateKey, phonePubRaw, tokenCopy, deviceId);
      } catch (err) {
        throw new MobilePairError(err instanceof E2eError ? err.message : "key derivation failed");
      }
      try {
        const sas: string = await sasCode(b64uEncode(tokenCopy), pcPubB64, req.pub, deviceId);
        return await this.persistPairedDevice(
          deviceId,
          rawKey,
          sas,
          sanitizeDeviceName(req.device_name),
          host,
        );
      } finally {
        rawKey.fill(0);
      }
    } finally {
      tokenCopy.fill(0);
    }
  }

  private async loadDeviceKey(deviceId: string): Promise<DeviceKey> {
    const device: StoredDevice | undefined = this.devices.get(deviceId);
    const keyB64: string | null = this.secrets.get(secretName(deviceId));
    if (!device || keyB64 === null) {
      throw new MobileAuthError("unknown or revoked device");
    }
    let rawKey: Uint8Array | null = null;
    try {
      rawKey = b64uDecode(keyB64);
      return await importAesKey(rawKey, false);
    } catch {
      throw new MobileAuthError("unknown or revoked device");
    } finally {
      rawKey?.fill(0);
    }
  }

  private async decryptDeviceEnvelope<T>(
    key: DeviceKey,
    dir: "c2s:rpc" | "c2s:stream",
    env: E2eEnvelope,
  ): Promise<T> {
    try {
      return await openEnvelope<T>(key, dir, env);
    } catch (err) {
      if (err instanceof DecryptError || err instanceof E2eError) {
        throw new MobileAuthError("decryption failed");
      }
      throw err;
    }
  }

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

    const key: DeviceKey = await this.loadDeviceKey(env.device_id);
    const payload: T = await this.decryptDeviceEnvelope<T>(key, dir, env);

    const currentDevice: StoredDevice | undefined = this.devices.get(env.device_id);
    if (!currentDevice || !this.secrets.has(secretName(env.device_id))) {
      throw new MobileAuthError("unknown or revoked device");
    }

    let guard: ReplayGuard | undefined = this.guards.get(currentDevice.id);
    if (!guard) {
      guard = new ReplayGuard(currentDevice.replay_floor);
      this.guards.set(currentDevice.id, guard);
    }

    const nowMs: number = this.now();
    guard.check(env.seq, env.timestamp, nowMs);

    currentDevice.last_seen_at = nowMs;
    this.dirty = true;

    const highest: number = guard.highest();
    if (highest >= currentDevice.replay_floor + REPLAY_FLUSH_STEP) {
      currentDevice.replay_floor = highest;
      this.save();
    }

    return { deviceId: currentDevice.id, key, seq: env.seq, payload };
  }

  sealDeviceRpc(
    deviceId: string,
    key: DeviceKey,
    seq: number,
    payload: unknown,
  ): Promise<E2eEnvelope> {
    return sealEnvelope(key, { device_id: deviceId, dir: "s2c:rpc", seq, ts: this.now() }, payload);
  }

  sealDeviceStream(
    deviceId: string,
    key: DeviceKey,
    streamId: string,
    seq: number,
    payload: unknown,
  ): Promise<E2eStreamFrame> {
    return sealStreamFrame(key, { device_id: deviceId, stream_id: streamId, seq }, payload);
  }

  registerStream(deviceId: string, controller: AbortController): () => void {
    if (!this.devices.has(deviceId) || !this.secrets.has(secretName(deviceId))) {
      controller.abort();
      return (): void => {};
    }
    let active: Set<AbortController> | undefined = this.streams.get(deviceId);
    if (!active) {
      active = new Set();
      this.streams.set(deviceId, active);
    }
    active.add(controller);

    return (): void => {
      const current: Set<AbortController> | undefined = this.streams.get(deviceId);
      if (!current) return;
      current.delete(controller);
      if (current.size === 0) this.streams.delete(deviceId);
    };
  }

  revoke(deviceId: string): boolean {
    const active: Set<AbortController> | undefined = this.streams.get(deviceId);
    if (active) {
      this.streams.delete(deviceId);
      for (const controller of [...active]) controller.abort();
    }
    const droppedSecret: boolean = this.secrets.drop(secretName(deviceId));
    this.guards.delete(deviceId);
    const hadDevice: boolean = this.devices.delete(deviceId);
    if (hadDevice) this.save();
    return hadDevice || droppedSecret;
  }

  rename(deviceId: string, name: string): boolean {
    const device: StoredDevice | undefined = this.devices.get(deviceId);
    if (!device) return false;
    const clean: string = normalizeDeviceName(name);
    if (!clean) throw new MobilePairError("device name must not be empty");
    device.name = clean;
    this.save();
    return true;
  }

  flushReplayFloors(): void {
    let changed: boolean = this.dirty;
    for (const device of this.devices.values()) {
      const guard: ReplayGuard | undefined = this.guards.get(device.id);
      if (guard && guard.highest() > device.replay_floor) {
        device.replay_floor = guard.highest();
        changed = true;
      }
    }
    if (changed) this.save();
  }

  closeAllStreams(): void {
    const all: Set<AbortController>[] = [...this.streams.values()];
    this.streams.clear();
    for (const set of all) {
      for (const controller of [...set]) controller.abort();
    }
  }
}
