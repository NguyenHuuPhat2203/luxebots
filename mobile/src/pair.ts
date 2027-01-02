/**
 * Pure pairing UX helpers for the mobile PWA: safe `#pair=` fragment extraction, default device
 * label inference from user-agent strings, and revocation error detection.
 */

import type { PairingPayload } from "../../src/core/wire.ts";
import { DEVICE_REVOKED_ERROR } from "./fleet.ts";
import { type MobileRoute, parseHash } from "./nav.ts";
import { parsePairingPayload } from "./transport.ts";

export interface PendingPair {
  readonly payload: PairingPayload | null;
}

export interface HashCapture {
  readonly route: MobileRoute;
  readonly pendingPair: PendingPair | null;
  readonly shouldScrub: boolean;
}

/** Pick a concise, editable default device label from a browser user-agent string. */
export function detectDeviceLabel(userAgent: string): string {
  if (/ipad/i.test(userAgent)) return "iPad";
  if (/iphone/i.test(userAgent)) return "iPhone";
  if (/android/i.test(userAgent)) return "Android";
  return "Mobile";
}

/**
 * Inspect `location.hash` for a `#pair=...` deep link. When present, returns `shouldScrub: true`
 * so the caller can immediately clear `location.hash` via `history.replaceState` before any
 * network I/O, along with the validated payload (or `null` if malformed).
 */
export function capturePairFromHash(hash: string): HashCapture {
  const parsed = parseHash(hash);
  if (parsed.kind === "pair_reserved") {
    return {
      route: { kind: "fleet" },
      pendingPair: { payload: parsePairingPayload(parsed.payload) },
      shouldScrub: true,
    };
  }
  return {
    route: parsed,
    pendingPair: null,
    shouldScrub: false,
  };
}

/** Returns true when a transport error string indicates the computer revoked this device. */
export function isDeviceRevokedMessage(error: string | null | undefined): boolean {
  return error === DEVICE_REVOKED_ERROR;
}

/** Format an unexpected exception during pairing into an actionable user-facing message. */
export function formatPairingError(
  err: unknown,
  secureContext = typeof globalThis.crypto?.subtle !== "undefined" &&
    (globalThis as { readonly isSecureContext?: boolean }).isSecureContext !== false,
): string {
  if (!secureContext) {
    return "End-to-end pairing requires HTTPS (Web Crypto is unavailable in this browser context).";
  }
  if (err instanceof Error && err.message.trim() !== "") {
    return err.message;
  }
  return "Pairing failed unexpectedly. Try again with a fresh pairing link.";
}
