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

export function detectDeviceLabel(userAgent: string): string {
  if (/ipad/i.test(userAgent)) return "iPad";
  if (/iphone/i.test(userAgent)) return "iPhone";
  if (/android/i.test(userAgent)) return "Android";
  return "Mobile";
}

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

export function isDeviceRevokedMessage(error: string | null | undefined): boolean {
  return error === DEVICE_REVOKED_ERROR;
}

export function formatPairingError(
  error: unknown,
  secureContext: boolean = typeof globalThis.crypto?.subtle !== "undefined" &&
    (globalThis as { readonly isSecureContext?: boolean }).isSecureContext !== false,
): string {
  if (!secureContext) {
    return "End-to-end pairing requires HTTPS (Web Crypto is unavailable in this browser context).";
  }
  if (error instanceof Error && error.message.trim() !== "") {
    return error.message;
  }
  return "Pairing failed unexpectedly. Try again with a fresh pairing link.";
}
