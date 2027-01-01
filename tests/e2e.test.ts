import assert from "node:assert/strict";
import { test } from "node:test";
import {
  b64uDecode,
  b64uEncode,
  CLOCK_SKEW_MS,
  constantTimeEqual,
  DecryptError,
  deriveDeviceKeyBytes,
  E2E_VERSION,
  E2eError,
  type EnvelopeDir,
  generateEcdhKeyPair,
  importAesKey,
  openEnvelope,
  openStreamFrame,
  REPLAY_WINDOW,
  ReplayError,
  ReplayGuard,
  sasCode,
  sealEnvelope,
  sealStreamFrame,
} from "../src/std/e2e.ts";

function randomBytes(len: number): Uint8Array {
  const buf = new Uint8Array(len);
  globalThis.crypto.getRandomValues(buf);
  return buf;
}

test("test_ecdh_p256_hkdf_and_sas_match_across_both_sides_and_reject_mitm_key", async () => {
  assert.equal(E2E_VERSION, 1);
  assert.equal(CLOCK_SKEW_MS, 300_000);
  assert.equal(REPLAY_WINDOW, 128);

  const pc = await generateEcdhKeyPair();
  const phone = await generateEcdhKeyPair();
  const mitm = await generateEcdhKeyPair();

  assert.equal(pc.publicRaw.byteLength, 65);
  assert.equal(pc.publicRaw[0], 0x04);
  assert.equal(phone.publicRaw.byteLength, 65);
  assert.equal(phone.publicRaw[0], 0x04);

  const token = randomBytes(32);
  const deviceId = "a1b2c3d4e5f60718";

  const pcDerived = await deriveDeviceKeyBytes(pc.privateKey, phone.publicRaw, token, deviceId);
  const phoneDerived = await deriveDeviceKeyBytes(phone.privateKey, pc.publicRaw, token, deviceId);

  assert.equal(pcDerived.byteLength, 32);
  assert.equal(phoneDerived.byteLength, 32);
  assert.equal(constantTimeEqual(pcDerived, phoneDerived), true);

  const tokenB64 = b64uEncode(token);
  const pcPubB64 = b64uEncode(pc.publicRaw);
  const phonePubB64 = b64uEncode(phone.publicRaw);
  const mitmPubB64 = b64uEncode(mitm.publicRaw);

  const pcSas = await sasCode(tokenB64, pcPubB64, phonePubB64, deviceId);
  const phoneSas = await sasCode(tokenB64, pcPubB64, phonePubB64, deviceId);
  assert.equal(pcSas, phoneSas);
  assert.match(pcSas, /^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/);

  const nonExtractable = await importAesKey(phoneDerived);
  assert.equal(nonExtractable.extractable, false);
  const explicitlyNonExtractable = await importAesKey(phoneDerived, false);
  assert.equal(explicitlyNonExtractable.extractable, false);
  const extractable = await importAesKey(pcDerived, true);
  assert.equal(extractable.extractable, true);

  await assert.rejects(() => importAesKey(new Uint8Array(16)), E2eError);

  // Substituting an attacker's public key changes both derived key and SAS
  const mitmDerived = await deriveDeviceKeyBytes(pc.privateKey, mitm.publicRaw, token, deviceId);
  assert.equal(constantTimeEqual(pcDerived, mitmDerived), false);
  const mitmSas = await sasCode(tokenB64, pcPubB64, mitmPubB64, deviceId);
  assert.notEqual(pcSas, mitmSas);

  // Changing deviceId or token changes derived key
  const otherDeviceKey = await deriveDeviceKeyBytes(
    pc.privateKey,
    phone.publicRaw,
    token,
    "ffffffffffffffff",
  );
  assert.equal(constantTimeEqual(pcDerived, otherDeviceKey), false);
  const otherTokenKey = await deriveDeviceKeyBytes(
    pc.privateKey,
    phone.publicRaw,
    randomBytes(32),
    deviceId,
  );
  assert.equal(constantTimeEqual(pcDerived, otherTokenKey), false);
});

test("test_sealEnvelope_and_openEnvelope_bind_aad_and_reject_tampering", async () => {
  const key = await importAesKey(randomBytes(32));
  const otherKey = await importAesKey(randomBytes(32));
  const payload = {
    action: "Đăng nhập",
    nested: { count: 42, ok: true, tags: ["tiếng Việt", "e2e"] },
  };
  const baseMeta = {
    device_id: "dev_0123456789ab",
    dir: "c2s:rpc" as EnvelopeDir,
    seq: 7,
    ts: 1_700_000_000_000,
  };

  const env1 = await sealEnvelope(key, baseMeta, payload);
  const env2 = await sealEnvelope(key, baseMeta, payload);

  assert.equal(env1.v, 1);
  assert.equal(env1.device_id, baseMeta.device_id);
  assert.equal(env1.seq, baseMeta.seq);
  assert.equal(env1.ts, baseMeta.ts);
  assert.equal(b64uDecode(env1.nonce).byteLength, 12);
  assert.notEqual(env1.nonce, env2.nonce);
  assert.notEqual(env1.ct, env2.ct);

  const opened = await openEnvelope<typeof payload>(key, "c2s:rpc", env1);
  assert.deepEqual(opened, payload);

  // Round-trip all allowed directions
  for (const dir of ["c2s:rpc", "s2c:rpc", "c2s:stream", "s2c:confirm"] as const) {
    const sealed = await sealEnvelope(key, { ...baseMeta, dir }, { dir, label: "Đăng nhập" });
    const result = await openEnvelope<{ dir: EnvelopeDir; label: string }>(key, dir, sealed);
    assert.deepEqual(result, { dir, label: "Đăng nhập" });
  }

  // Tampering any AAD-bound field or ciphertext/nonce fails with DecryptError
  await assert.rejects(() => openEnvelope(key, "c2s:rpc", { ...env1, seq: 8 }), DecryptError);
  await assert.rejects(
    () => openEnvelope(key, "c2s:rpc", { ...env1, ts: baseMeta.ts + 1 }),
    DecryptError,
  );
  await assert.rejects(
    () => openEnvelope(key, "c2s:rpc", { ...env1, device_id: "dev_other" }),
    DecryptError,
  );
  await assert.rejects(() => openEnvelope(key, "s2c:rpc", env1), DecryptError);
  await assert.rejects(() => openEnvelope(otherKey, "c2s:rpc", env1), DecryptError);

  const tamperedNonce = b64uDecode(env1.nonce);
  tamperedNonce[0] ^= 0x01;
  await assert.rejects(
    () => openEnvelope(key, "c2s:rpc", { ...env1, nonce: b64uEncode(tamperedNonce) }),
    DecryptError,
  );

  const tamperedCt = b64uDecode(env1.ct);
  tamperedCt[tamperedCt.length - 1] ^= 0x80;
  await assert.rejects(
    () => openEnvelope(key, "c2s:rpc", { ...env1, ct: b64uEncode(tamperedCt) }),
    DecryptError,
  );

  // Malformed version / nonce / ct
  await assert.rejects(
    () => openEnvelope(key, "c2s:rpc", { ...env1, v: 2 as unknown as 1 }),
    DecryptError,
  );
  await assert.rejects(
    () => openEnvelope(key, "c2s:rpc", { ...env1, nonce: b64uEncode(new Uint8Array(8)) }),
    DecryptError,
  );
  await assert.rejects(
    () => openEnvelope(key, "c2s:rpc", { ...env1, ct: "!!!not-base64url!!!" }),
    DecryptError,
  );
});

test("test_sealStreamFrame_enforces_strict_monotonic_seq_and_stream_id_binding", async () => {
  const key = await importAesKey(randomBytes(32));
  const deviceId = "dev_stream_01";
  const streamId = "0123456789abcdef";

  const frames = [
    await sealStreamFrame(key, { device_id: deviceId, stream_id: streamId, seq: 1 }, { n: 1 }),
    await sealStreamFrame(
      key,
      { device_id: deviceId, stream_id: streamId, seq: 2 },
      { n: 2, text: "Đăng nhập" },
    ),
    await sealStreamFrame(key, { device_id: deviceId, stream_id: streamId, seq: 3 }, { n: 3 }),
  ];

  assert.deepEqual(
    await openStreamFrame<{ n: number }>(
      key,
      { device_id: deviceId, stream_id: streamId, expected_seq: 1 },
      frames[0],
    ),
    { n: 1 },
  );
  assert.deepEqual(
    await openStreamFrame<{ n: number; text: string }>(
      key,
      { device_id: deviceId, stream_id: streamId, expected_seq: 2 },
      frames[1],
    ),
    { n: 2, text: "Đăng nhập" },
  );
  assert.deepEqual(
    await openStreamFrame<{ n: number }>(
      key,
      { device_id: deviceId, stream_id: streamId, expected_seq: 3 },
      frames[2],
    ),
    { n: 3 },
  );

  // Replaying seq 2 when expecting seq 3 throws ReplayError
  await assert.rejects(
    () =>
      openStreamFrame(
        key,
        { device_id: deviceId, stream_id: streamId, expected_seq: 3 },
        frames[1],
      ),
    ReplayError,
  );

  // Skipping to seq 4 when expecting seq 3 throws ReplayError
  const frame4 = await sealStreamFrame(
    key,
    { device_id: deviceId, stream_id: streamId, seq: 4 },
    { n: 4 },
  );
  await assert.rejects(
    () =>
      openStreamFrame(key, { device_id: deviceId, stream_id: streamId, expected_seq: 3 }, frame4),
    ReplayError,
  );

  // Wrong stream_id or device_id throws DecryptError
  await assert.rejects(
    () =>
      openStreamFrame(
        key,
        { device_id: deviceId, stream_id: "fedcba9876543210", expected_seq: 1 },
        frames[0],
      ),
    DecryptError,
  );
  await assert.rejects(
    () =>
      openStreamFrame(
        key,
        { device_id: "other_dev", stream_id: streamId, expected_seq: 1 },
        frames[0],
      ),
    DecryptError,
  );

  // Tampering ciphertext throws DecryptError
  const badCt = b64uDecode(frames[0].ct);
  badCt[0] ^= 0xff;
  await assert.rejects(
    () =>
      openStreamFrame(
        key,
        { device_id: deviceId, stream_id: streamId, expected_seq: 1 },
        { ...frames[0], ct: b64uEncode(badCt) },
      ),
    DecryptError,
  );
});

test("test_ReplayGuard_supports_128_slot_out_of_order_window_restart_floor_and_clock_skew", () => {
  const now = 1_700_000_000_000;
  const guard = new ReplayGuard();
  assert.equal(guard.highest(), 0);

  // Out-of-order parallel RPCs within the 128-slot window all pass
  for (const seq of [5, 2, 4, 1, 3]) {
    guard.check(seq, now, now);
  }
  assert.equal(guard.highest(), 5);

  // Duplicate seq is rejected
  assert.throws(() => guard.check(3, now, now), ReplayError);
  assert.throws(() => guard.check(5, now, now), ReplayError);

  // Exact 128-slot boundary: highest = 200 -> 73 (offset 127) passes, 72 (offset 128) fails
  guard.check(200, now, now);
  assert.equal(guard.highest(), 200);
  guard.check(73, now, now);
  assert.throws(() => guard.check(73, now, now), ReplayError);
  assert.throws(() => guard.check(72, now, now), ReplayError);
  assert.throws(() => guard.check(6, now, now), ReplayError);

  // Exact 128-slot boundary: shift an earlier seen seq to offset 127 and confirm duplicate rejection
  const shiftGuard = new ReplayGuard();
  shiftGuard.check(2, now, now);
  shiftGuard.check(129, now, now); // diff = 127 -> seq 2 sits at exact bit 127
  assert.throws(() => shiftGuard.check(2, now, now), ReplayError);
  assert.throws(() => shiftGuard.check(1, now, now), ReplayError); // offset 128 -> outside window
  shiftGuard.check(3, now, now); // offset 126 -> unseen, accepted

  // Large forward jump works in O(1) without memory blowup
  guard.check(1_000_000, now, now);
  assert.equal(guard.highest(), 1_000_000);
  guard.check(1_000_000 - 127, now, now);
  assert.throws(() => guard.check(1_000_000 - 128, now, now), ReplayError);

  // Persisted restart floor rejects seq <= floor even after higher seqs arrive
  const restarted = new ReplayGuard(50);
  assert.equal(restarted.highest(), 50);
  assert.throws(() => restarted.check(50, now, now), ReplayError);
  assert.throws(() => restarted.check(1, now, now), ReplayError);
  restarted.check(55, now, now);
  restarted.check(51, now, now);
  assert.throws(() => restarted.check(50, now, now), ReplayError);
  assert.throws(() => restarted.check(51, now, now), ReplayError);
  assert.equal(restarted.highest(), 55);

  // Clock skew boundary (+/- 300_000ms inclusive) and state atomicity on failure
  const skewed = new ReplayGuard();
  assert.throws(() => skewed.check(10, now - CLOCK_SKEW_MS - 1, now), ReplayError);
  assert.throws(() => skewed.check(10, now + CLOCK_SKEW_MS + 1, now), ReplayError);
  assert.equal(skewed.highest(), 0);
  skewed.check(10, now - CLOCK_SKEW_MS, now);
  skewed.check(11, now + CLOCK_SKEW_MS, now);
  assert.equal(skewed.highest(), 11);

  // Invalid sequence numbers are rejected
  assert.throws(() => skewed.check(0, now, now), ReplayError);
  assert.throws(() => skewed.check(-5, now, now), ReplayError);
  assert.throws(() => skewed.check(12.5, now, now), ReplayError);
  assert.throws(() => skewed.check(Number.NaN, now, now), ReplayError);
});

test("test_b64u_and_constantTimeEqual_handle_edge_cases_and_reject_invalid_input", () => {
  for (const len of [0, 1, 2, 3, 4, 12, 32, 65, 255]) {
    const raw = randomBytes(len);
    const encoded = b64uEncode(raw);
    assert.equal(encoded, Buffer.from(raw).toString("base64url"));
    assert.doesNotMatch(encoded, /[+/=]/);
    const decoded = b64uDecode(encoded);
    assert.equal(constantTimeEqual(raw, decoded), true);
  }

  // Invalid base64url inputs throw DecryptError (subclass of E2eError)
  for (const bad of ["a", "abc=", "ab+c", "ab/c", "ab c", "ab\nc", "AB"]) {
    // Note: "AB" has non-zero lower 4 bits in 'B' (index 1 = 0b000001) -> non-canonical
    assert.throws(() => b64uDecode(bad), DecryptError);
  }

  assert.equal(constantTimeEqual(new Uint8Array(0), new Uint8Array(0)), true);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3])), true);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4])), false);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2])), false);
});
