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
} from "../src/core/e2e.ts";

function randomBytes(len: number): Uint8Array {
  const buf: Uint8Array = new Uint8Array(len);
  globalThis.crypto.getRandomValues(buf);
  return buf;
}

test("test_ecdh_p256_hkdf_and_sas_match_across_both_sides_and_reject_mitm_key", async () => {
  assert.equal(E2E_VERSION, 1);
  assert.equal(CLOCK_SKEW_MS, 300_000);
  assert.equal(REPLAY_WINDOW, 128);

  const hostPair = await generateEcdhKeyPair();
  const phone = await generateEcdhKeyPair();
  const mitm = await generateEcdhKeyPair();

  assert.equal(hostPair.publicRaw.byteLength, 65);
  assert.equal(hostPair.publicRaw[0], 0x04);
  assert.equal(phone.publicRaw.byteLength, 65);
  assert.equal(phone.publicRaw[0], 0x04);

  const token: Uint8Array = randomBytes(32);
  const deviceId: string = "a1b2c3d4e5f60718";

  const pcDerived: Uint8Array = await deriveDeviceKeyBytes(
    hostPair.privateKey,
    phone.publicRaw,
    token,
    deviceId,
  );
  const phoneDerived: Uint8Array = await deriveDeviceKeyBytes(
    phone.privateKey,
    hostPair.publicRaw,
    token,
    deviceId,
  );

  assert.equal(pcDerived.byteLength, 32);
  assert.equal(phoneDerived.byteLength, 32);
  assert.equal(constantTimeEqual(pcDerived, phoneDerived), true);

  const tokenB64: string = b64uEncode(token);
  const pcPubB64: string = b64uEncode(hostPair.publicRaw);
  const phonePubB64: string = b64uEncode(phone.publicRaw);
  const mitmPubB64: string = b64uEncode(mitm.publicRaw);

  const pcSas: string = await sasCode(tokenB64, pcPubB64, phonePubB64, deviceId);
  const phoneSas: string = await sasCode(tokenB64, pcPubB64, phonePubB64, deviceId);
  assert.equal(pcSas, phoneSas);
  assert.match(pcSas, /^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/);

  const nonExtractable = await importAesKey(phoneDerived);
  assert.equal(nonExtractable.extractable, false);
  const explicitlyNonExtractable = await importAesKey(phoneDerived, false);
  assert.equal(explicitlyNonExtractable.extractable, false);
  const extractable = await importAesKey(pcDerived, true);
  assert.equal(extractable.extractable, true);

  await assert.rejects(() => importAesKey(new Uint8Array(16)), E2eError);

  const mitmDerived: Uint8Array = await deriveDeviceKeyBytes(
    hostPair.privateKey,
    mitm.publicRaw,
    token,
    deviceId,
  );
  assert.equal(constantTimeEqual(pcDerived, mitmDerived), false);
  const mitmSas: string = await sasCode(tokenB64, pcPubB64, mitmPubB64, deviceId);
  assert.notEqual(pcSas, mitmSas);

  const otherDeviceKey: Uint8Array = await deriveDeviceKeyBytes(
    hostPair.privateKey,
    phone.publicRaw,
    token,
    "ffffffffffffffff",
  );
  assert.equal(constantTimeEqual(pcDerived, otherDeviceKey), false);
  const otherTokenKey: Uint8Array = await deriveDeviceKeyBytes(
    hostPair.privateKey,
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

  assert.equal(env1.version, 1);
  assert.equal(env1.device_id, baseMeta.device_id);
  assert.equal(env1.seq, baseMeta.seq);
  assert.equal(env1.timestamp, baseMeta.ts);
  assert.equal(b64uDecode(env1.nonce).byteLength, 12);
  assert.notEqual(env1.nonce, env2.nonce);
  assert.notEqual(env1.ciphertext, env2.ciphertext);

  const opened = await openEnvelope<typeof payload>(key, "c2s:rpc", env1);
  assert.deepEqual(opened, payload);

  for (const dir of ["c2s:rpc", "s2c:rpc", "c2s:stream", "s2c:confirm"] as const) {
    const sealed = await sealEnvelope(key, { ...baseMeta, dir }, { dir, label: "Đăng nhập" });
    const result = await openEnvelope<{ dir: EnvelopeDir; label: string }>(key, dir, sealed);
    assert.deepEqual(result, { dir, label: "Đăng nhập" });
  }

  await assert.rejects(() => openEnvelope(key, "c2s:rpc", { ...env1, seq: 8 }), DecryptError);
  await assert.rejects(
    () => openEnvelope(key, "c2s:rpc", { ...env1, timestamp: baseMeta.ts + 1 }),
    DecryptError,
  );
  await assert.rejects(
    () => openEnvelope(key, "c2s:rpc", { ...env1, device_id: "dev_other" }),
    DecryptError,
  );
  await assert.rejects(() => openEnvelope(key, "s2c:rpc", env1), DecryptError);
  await assert.rejects(() => openEnvelope(otherKey, "c2s:rpc", env1), DecryptError);

  const tamperedNonce: Uint8Array = b64uDecode(env1.nonce);
  tamperedNonce[0] ^= 0x01;
  await assert.rejects(
    () => openEnvelope(key, "c2s:rpc", { ...env1, nonce: b64uEncode(tamperedNonce) }),
    DecryptError,
  );

  const tamperedCipher: Uint8Array = b64uDecode(env1.ciphertext);
  tamperedCipher[tamperedCipher.length - 1] ^= 0x80;
  await assert.rejects(
    () => openEnvelope(key, "c2s:rpc", { ...env1, ciphertext: b64uEncode(tamperedCipher) }),
    DecryptError,
  );

  await assert.rejects(
    () => openEnvelope(key, "c2s:rpc", { ...env1, version: 2 as unknown as 1 }),
    DecryptError,
  );
  await assert.rejects(
    () => openEnvelope(key, "c2s:rpc", { ...env1, nonce: b64uEncode(new Uint8Array(8)) }),
    DecryptError,
  );
  await assert.rejects(
    () => openEnvelope(key, "c2s:rpc", { ...env1, ciphertext: "!!!not-base64url!!!" }),
    DecryptError,
  );
});

test("test_sealStreamFrame_enforces_strict_monotonic_seq_and_stream_id_binding", async () => {
  const key = await importAesKey(randomBytes(32));
  const deviceId: string = "dev_stream_01";
  const streamId: string = "0123456789abcdef";

  const frames = [
    await sealStreamFrame(key, { device_id: deviceId, stream_id: streamId, seq: 1 }, { num: 1 }),
    await sealStreamFrame(
      key,
      { device_id: deviceId, stream_id: streamId, seq: 2 },
      { num: 2, text: "Đăng nhập" },
    ),
    await sealStreamFrame(key, { device_id: deviceId, stream_id: streamId, seq: 3 }, { num: 3 }),
  ];

  assert.deepEqual(
    await openStreamFrame<{ num: number }>(
      key,
      { device_id: deviceId, stream_id: streamId, expected_seq: 1 },
      frames[0],
    ),
    { num: 1 },
  );
  assert.deepEqual(
    await openStreamFrame<{ num: number; text: string }>(
      key,
      { device_id: deviceId, stream_id: streamId, expected_seq: 2 },
      frames[1],
    ),
    { num: 2, text: "Đăng nhập" },
  );
  assert.deepEqual(
    await openStreamFrame<{ num: number }>(
      key,
      { device_id: deviceId, stream_id: streamId, expected_seq: 3 },
      frames[2],
    ),
    { num: 3 },
  );

  await assert.rejects(
    () =>
      openStreamFrame(
        key,
        { device_id: deviceId, stream_id: streamId, expected_seq: 3 },
        frames[1],
      ),
    ReplayError,
  );

  const frame4 = await sealStreamFrame(
    key,
    { device_id: deviceId, stream_id: streamId, seq: 4 },
    { num: 4 },
  );
  await assert.rejects(
    () =>
      openStreamFrame(key, { device_id: deviceId, stream_id: streamId, expected_seq: 3 }, frame4),
    ReplayError,
  );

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

  const badCipher: Uint8Array = b64uDecode(frames[0].ciphertext);
  badCipher[0] ^= 0xff;
  await assert.rejects(
    () =>
      openStreamFrame(
        key,
        { device_id: deviceId, stream_id: streamId, expected_seq: 1 },
        { ...frames[0], ciphertext: b64uEncode(badCipher) },
      ),
    DecryptError,
  );
});

test("test_ReplayGuard_supports_128_slot_out_of_order_window_restart_floor_and_clock_skew", () => {
  const now: number = 1_700_000_000_000;
  const guard: ReplayGuard = new ReplayGuard();
  assert.equal(guard.highest(), 0);

  for (const seq of [5, 2, 4, 1, 3]) {
    guard.check(seq, now, now);
  }
  assert.equal(guard.highest(), 5);

  assert.throws(() => guard.check(3, now, now), ReplayError);
  assert.throws(() => guard.check(5, now, now), ReplayError);

  guard.check(200, now, now);
  assert.equal(guard.highest(), 200);
  guard.check(73, now, now);
  assert.throws(() => guard.check(73, now, now), ReplayError);
  assert.throws(() => guard.check(72, now, now), ReplayError);
  assert.throws(() => guard.check(6, now, now), ReplayError);

  const shiftGuard: ReplayGuard = new ReplayGuard();
  shiftGuard.check(2, now, now);
  shiftGuard.check(129, now, now);
  assert.throws(() => shiftGuard.check(2, now, now), ReplayError);
  assert.throws(() => shiftGuard.check(1, now, now), ReplayError);
  shiftGuard.check(3, now, now);

  guard.check(1_000_000, now, now);
  assert.equal(guard.highest(), 1_000_000);
  guard.check(1_000_000 - 127, now, now);
  assert.throws(() => guard.check(1_000_000 - 128, now, now), ReplayError);

  const restarted: ReplayGuard = new ReplayGuard(50);
  assert.equal(restarted.highest(), 50);
  assert.throws(() => restarted.check(50, now, now), ReplayError);
  assert.throws(() => restarted.check(1, now, now), ReplayError);
  restarted.check(55, now, now);
  restarted.check(51, now, now);
  assert.throws(() => restarted.check(50, now, now), ReplayError);
  assert.throws(() => restarted.check(51, now, now), ReplayError);
  assert.equal(restarted.highest(), 55);

  const skewed: ReplayGuard = new ReplayGuard();
  assert.throws(() => skewed.check(10, now - CLOCK_SKEW_MS - 1, now), ReplayError);
  assert.throws(() => skewed.check(10, now + CLOCK_SKEW_MS + 1, now), ReplayError);
  assert.equal(skewed.highest(), 0);
  skewed.check(10, now - CLOCK_SKEW_MS, now);
  skewed.check(11, now + CLOCK_SKEW_MS, now);
  assert.equal(skewed.highest(), 11);

  assert.throws(() => skewed.check(0, now, now), ReplayError);
  assert.throws(() => skewed.check(-5, now, now), ReplayError);
  assert.throws(() => skewed.check(12.5, now, now), ReplayError);
  assert.throws(() => skewed.check(Number.NaN, now, now), ReplayError);
});

test("test_b64u_and_constantTimeEqual_handle_edge_cases_and_reject_invalid_input", () => {
  for (const len of [0, 1, 2, 3, 4, 12, 32, 65, 255]) {
    const raw: Uint8Array = randomBytes(len);
    const encoded: string = b64uEncode(raw);
    assert.equal(encoded, Buffer.from(raw).toString("base64url"));
    assert.doesNotMatch(encoded, /[+/=]/);
    const decoded: Uint8Array = b64uDecode(encoded);
    assert.equal(constantTimeEqual(raw, decoded), true);
  }

  for (const bad of ["a", "abc=", "ab+c", "ab/c", "ab c", "ab\nc", "AB"]) {
    assert.throws(() => b64uDecode(bad), DecryptError);
  }

  assert.equal(constantTimeEqual(new Uint8Array(0), new Uint8Array(0)), true);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3])), true);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4])), false);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2])), false);
});
