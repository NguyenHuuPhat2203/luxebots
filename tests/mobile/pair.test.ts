import assert from "node:assert/strict";
import { test } from "node:test";
import {
  capturePairFromHash,
  detectDeviceLabel,
  formatPairingError,
  isDeviceRevokedMessage,
} from "../../mobile/src/pair.ts";
import { b64uEncode } from "../../src/core/e2e.ts";

function makeEncodedPairPayload(): string {
  const token = b64uEncode(new Uint8Array(32).fill(7));
  const pubBytes = new Uint8Array(65).fill(9);
  pubBytes[0] = 0x04;
  const pub = b64uEncode(pubBytes);
  const json = JSON.stringify({
    version: 1,
    url: "https://work-pc.tailnet.ts.net/",
    name: "Work PC",
    token,
    pub,
  });
  return b64uEncode(new TextEncoder().encode(json));
}

test("test_detectDeviceLabel_maps_common_mobile_user_agents", () => {
  assert.equal(
    detectDeviceLabel(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    ),
    "iPhone",
  );
  assert.equal(
    detectDeviceLabel("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15"),
    "iPad",
  );
  assert.equal(
    detectDeviceLabel("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Mobile"),
    "Android",
  );
  assert.equal(detectDeviceLabel("Mozilla/5.0 (X11; Linux x86_64)"), "Mobile");
  assert.equal(detectDeviceLabel(""), "Mobile");
});

test("test_capturePairFromHash_extracts_valid_and_invalid_pair_fragments_and_flags_scrub", () => {
  const encoded = makeEncodedPairPayload();
  const valid = capturePairFromHash(`#pair=${encoded}`);
  assert.equal(valid.shouldScrub, true);
  assert.deepEqual(valid.route, { kind: "fleet" });
  assert.equal(valid.pendingPair?.payload?.name, "Work PC");
  assert.equal(valid.pendingPair?.payload?.url, "https://work-pc.tailnet.ts.net");

  const malformed = capturePairFromHash("#pair=not-valid-payload");
  assert.equal(malformed.shouldScrub, true);
  assert.deepEqual(malformed.route, { kind: "fleet" });
  assert.notEqual(malformed.pendingPair, null);
  assert.equal(malformed.pendingPair?.payload, null);

  const empty = capturePairFromHash("#pair=");
  assert.equal(empty.shouldScrub, true);
  assert.notEqual(empty.pendingPair, null);
  assert.equal(empty.pendingPair?.payload, null);

  const normal = capturePairFromHash("#/m/abc/p/%2Frepo");
  assert.equal(normal.shouldScrub, false);
  assert.equal(normal.pendingPair, null);
  assert.deepEqual(normal.route, { kind: "project", machineId: "abc", repo: "/repo" });
});

test("test_isDeviceRevokedMessage_matches_revoked_transport_error", () => {
  assert.equal(isDeviceRevokedMessage("Device revoked — pair again"), true);
  assert.equal(isDeviceRevokedMessage("Pairing required"), false);
  assert.equal(isDeviceRevokedMessage("The server did not answer."), false);
  assert.equal(isDeviceRevokedMessage(null), false);
});

test("test_formatPairingError_handles_missing_web_crypto_and_unexpected_throws", () => {
  assert.equal(
    formatPairingError(new TypeError("Cannot read properties of undefined"), false),
    "End-to-end pairing requires HTTPS (Web Crypto is unavailable in this browser context).",
  );
  assert.equal(
    formatPairingError(new Error("IndexedDB quota exceeded"), true),
    "IndexedDB quota exceeded",
  );
  assert.equal(
    formatPairingError("non-error throw", true),
    "Pairing failed unexpectedly. Try again with a fresh pairing link.",
  );
});
