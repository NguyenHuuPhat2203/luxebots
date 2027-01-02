import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  b64uDecode,
  b64uEncode,
  constantTimeEqual,
  deriveDeviceKeyBytes,
  generateEcdhKeyPair,
  importAesKey,
  openEnvelope,
  openStreamFrame,
  ReplayError,
  sasCode,
  sealEnvelope,
} from "../src/core/e2e.ts";
import {
  MAX_PAIR_ATTEMPTS,
  MobileAuthError,
  MobileDevices,
  MobilePairError,
  PAIRING_TTL_S,
  validPublicUrl,
} from "../src/core/mobile.ts";
import { Secrets } from "../src/core/secrets.ts";
import type { PairingPayload } from "../src/core/wire.ts";
import { temporaryFolder } from "./support/helpers.ts";

function decodePairPayload(pairUrl: string, expectedOrigin: string): PairingPayload {
  const prefix: string = `${expectedOrigin}/#pair=`;
  assert.ok(pairUrl.startsWith(prefix), `expected pair_url to start with ${prefix}`);
  const encoded: string = pairUrl.slice(prefix.length);
  const raw: Uint8Array = b64uDecode(encoded);
  return JSON.parse(new TextDecoder().decode(raw)) as PairingPayload;
}

test("test_validPublicUrl_allows_https_and_loopback_only", () => {
  const cases: readonly (readonly [string, string | null])[] = [
    ["https://pc.tailnet.ts.net/", "https://pc.tailnet.ts.net"],
    ["https://pc.tailnet.ts.net", "https://pc.tailnet.ts.net"],
    ["https://pc.tailnet.ts.net:8443///", "https://pc.tailnet.ts.net:8443"],
    ["http://localhost:8765", "http://localhost:8765"],
    ["http://localhost:8765/", "http://localhost:8765"],
    ["http://127.0.0.1:8765", "http://127.0.0.1:8765"],
    ["http://[::1]:8765/", "http://[::1]:8765"],
    ["http://192.168.1.10:8765", null],
    ["http://example.com", null],
    ["ftp://x", null],
    ["*", null],
    ["", null],
    ["https://user:pass@pc.tailnet.ts.net", null],
    ["https://pc.tailnet.ts.net?foo=bar", null],
    ["https://pc.tailnet.ts.net#frag", null],
  ];

  for (const [input, expected] of cases) {
    assert.equal(validPublicUrl(input), expected, `validPublicUrl(${JSON.stringify(input)})`);
  }
});

test("test_MobileDevices_pairing_lifecycle_300s_ttl_single_use_and_rate_limit", async () => {
  assert.equal(PAIRING_TTL_S, 300);
  assert.equal(MAX_PAIR_ATTEMPTS, 5);

  const dir: string = temporaryFolder();
  const file: string = path.join(dir, "mobile.json");
  const secrets: Secrets = Secrets.inHome(dir);
  let clock: number = 1_700_000_000_000;
  const devices: MobileDevices = new MobileDevices({ file, secrets, now: () => clock });

  const mobileOrigin: string = "https://mobile.example.com";
  const host: string = "work-pc";

  assert.equal(devices.publicUrl(), null);
  await assert.rejects(() => devices.startPairing(mobileOrigin, host), MobilePairError);

  assert.throws(() => devices.setPublicUrl("http://192.168.1.10:8765"), MobilePairError);
  assert.equal(
    devices.setPublicUrl("https://work-pc.tailnet.ts.net/"),
    "https://work-pc.tailnet.ts.net",
  );
  assert.equal(devices.publicUrl(), "https://work-pc.tailnet.ts.net");

  await assert.rejects(() => devices.startPairing("*", host), MobilePairError);
  await assert.rejects(
    () => devices.startPairing("http://192.168.1.10:5173", host),
    MobilePairError,
  );

  const started = await devices.startPairing(`${mobileOrigin}/`, host);
  assert.equal(started.expires_at, clock + 300_000);
  assert.match(started.ticket_id, /^[0-9a-f]{8}$/);
  assert.ok(started.qr_svg.startsWith("<svg "));
  assert.ok(started.qr_svg.endsWith("</svg>"));

  const payload: PairingPayload = decodePairPayload(started.pair_url, mobileOrigin);
  assert.equal(payload.version, 1);
  assert.equal(payload.url, "https://work-pc.tailnet.ts.net");
  assert.equal(payload.name, host);
  assert.equal(b64uDecode(payload.token).byteLength, 32);
  assert.equal(b64uDecode(payload.pub).byteLength, 65);

  const statusWhileActive = devices.status();
  assert.equal(statusWhileActive.public_url, "https://work-pc.tailnet.ts.net");
  assert.equal(statusWhileActive.pairing_active, true);
  assert.equal(statusWhileActive.pairing_expires_at, clock + 300_000);
  assert.equal(statusWhileActive.devices.length, 0);
  assert.ok(!JSON.stringify(statusWhileActive).includes(payload.token));

  clock += 300_001;
  assert.equal(devices.status().pairing_active, false);
  assert.equal(devices.status().pairing_expires_at, null);

  const phone = await generateEcdhKeyPair();
  const phonePubB64: string = b64uEncode(phone.publicRaw);
  await assert.rejects(
    () =>
      devices.finishPairing(
        { version: 1, token: payload.token, pub: phonePubB64, device_name: "iPhone" },
        host,
      ),
    MobilePairError,
  );

  const started2 = await devices.startPairing(mobileOrigin, host);
  const payload2: PairingPayload = decodePairPayload(started2.pair_url, mobileOrigin);
  const badToken: string = b64uEncode(new Uint8Array(32).fill(7));

  for (let i = 0; i < MAX_PAIR_ATTEMPTS; i++) {
    const attemptToken: string = i === 0 ? "!!!not-base64url!!!" : badToken;
    await assert.rejects(
      () =>
        devices.finishPairing(
          { version: 1, token: attemptToken, pub: phonePubB64, device_name: "Attacker" },
          host,
        ),
      MobilePairError,
    );
  }
  assert.equal(devices.status().pairing_active, false);
  await assert.rejects(
    () =>
      devices.finishPairing(
        { version: 1, token: payload2.token, pub: phonePubB64, device_name: "Real Phone" },
        host,
      ),
    MobilePairError,
  );

  const started3 = await devices.startPairing(mobileOrigin, host);
  const payload3: PairingPayload = decodePairPayload(started3.pair_url, mobileOrigin);
  const reply = await devices.finishPairing(
    { version: 1, token: payload3.token, pub: phonePubB64, device_name: "  My iPhone \n " },
    host,
  );

  assert.equal(reply.version, 1);
  assert.match(reply.device_id, /^[0-9a-f]{16}$/);
  assert.equal(reply.host, host);
  assert.match(reply.sas, /^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/);
  assert.equal(devices.status().pairing_active, false);

  await assert.rejects(
    () =>
      devices.finishPairing(
        { version: 1, token: payload3.token, pub: phonePubB64, device_name: "Replay" },
        host,
      ),
    MobilePairError,
  );

  const phoneKeyBytes: Uint8Array = await deriveDeviceKeyBytes(
    phone.privateKey,
    b64uDecode(payload3.pub),
    b64uDecode(payload3.token),
    reply.device_id,
  );
  const phoneAesKey = await importAesKey(phoneKeyBytes, false);
  const expectedSas: string = await sasCode(
    payload3.token,
    payload3.pub,
    phonePubB64,
    reply.device_id,
  );
  assert.equal(reply.sas, expectedSas);

  const confirm = await openEnvelope<{ ok: boolean; host: string; device_id: string }>(
    phoneAesKey,
    "s2c:confirm",
    reply.confirm,
  );
  assert.deepEqual(confirm, { ok: true, host, device_id: reply.device_id });

  const storedKeyB64: string | null = secrets.get(`mobile.device_key:${reply.device_id}`);
  assert.ok(storedKeyB64 !== null);
  assert.equal(constantTimeEqual(b64uDecode(storedKeyB64), phoneKeyBytes), true);

  const diskText: string = readFileSync(file, "utf-8");
  assert.ok(!diskText.includes(storedKeyB64));
  assert.ok(!diskText.includes(payload3.token));

  const statusAfter = devices.status();
  assert.ok(!JSON.stringify(statusAfter).includes(storedKeyB64));
  assert.equal(statusAfter.devices.length, 1);
  assert.deepEqual(statusAfter.devices[0], {
    id: reply.device_id,
    name: "My iPhone",
    sas: expectedSas,
    created_at: clock,
    last_seen_at: null,
  });

  devices.setPublicUrl("https://my-workstation-01.tail1a2b3c.ts.net/");
  const longPair = await devices.startPairing(
    "https://luxebots-mobile.pages.dev",
    "my-workstation-01",
  );
  assert.ok(longPair.pair_url.length > 320);
  assert.ok(longPair.qr_svg.startsWith("<svg "));
  assert.equal(devices.setPublicUrl(null), null);
  assert.equal(devices.publicUrl(), null);
});

test("test_MobileDevices_revoke_aborts_streams_and_persists_replay_floor_across_restart", async () => {
  const dir: string = temporaryFolder();
  const file: string = path.join(dir, "mobile.json");
  const secrets: Secrets = Secrets.inHome(dir);
  let clock: number = 1_700_000_000_000;

  const devices: MobileDevices = new MobileDevices({ file, secrets, now: () => clock });
  devices.setPublicUrl("https://work-pc.tailnet.ts.net");
  const started = await devices.startPairing("https://mobile.example.com", "work-pc");
  const payload: PairingPayload = decodePairPayload(started.pair_url, "https://mobile.example.com");

  const phone = await generateEcdhKeyPair();
  const reply = await devices.finishPairing(
    {
      version: 1,
      token: payload.token,
      pub: b64uEncode(phone.publicRaw),
      device_name: "Pixel",
    },
    "work-pc",
  );
  const deviceId: string = reply.device_id;
  const phoneKeyBytes: Uint8Array = await deriveDeviceKeyBytes(
    phone.privateKey,
    b64uDecode(payload.pub),
    b64uDecode(payload.token),
    deviceId,
  );
  const phoneKey = await importAesKey(phoneKeyBytes, false);

  const env1 = await sealEnvelope(
    phoneKey,
    { device_id: deviceId, dir: "c2s:rpc", seq: 1, ts: clock },
    { method: "GET", path: "/api/status" },
  );
  const opened1 = await devices.openDeviceEnvelope<{ method: string; path: string }>(
    "c2s:rpc",
    env1,
  );
  assert.equal(opened1.deviceId, deviceId);
  assert.equal(opened1.seq, 1);
  assert.deepEqual(opened1.payload, { method: "GET", path: "/api/status" });

  clock += 1000;
  const env2 = await sealEnvelope(
    phoneKey,
    { device_id: deviceId, dir: "c2s:rpc", seq: 2, ts: clock },
    { method: "GET", path: "/api/projects" },
  );
  const opened2 = await devices.openDeviceEnvelope<{ method: string; path: string }>(
    "c2s:rpc",
    env2,
  );
  assert.equal(opened2.seq, 2);

  const attackerKey = await importAesKey(new Uint8Array(32).fill(9), false);
  const forged = await sealEnvelope(
    attackerKey,
    { device_id: deviceId, dir: "c2s:rpc", seq: 999_999, ts: clock },
    { forged: true },
  );
  await assert.rejects(() => devices.openDeviceEnvelope("c2s:rpc", forged), MobileAuthError);

  const rpcResp = await devices.sealDeviceRpc(deviceId, opened2.key, 2, {
    status: 200,
    content_type: "application/json",
    body: { ok: true },
  });
  const decResp = await openEnvelope<{ status: number; body: { ok: boolean } }>(
    phoneKey,
    "s2c:rpc",
    rpcResp,
  );
  assert.equal(decResp.status, 200);
  assert.deepEqual(decResp.body, { ok: true });

  const streamFrame = await devices.sealDeviceStream(deviceId, opened2.key, "stream01", 1, {
    type: "notify",
    channel: "",
    text: "hello",
  });
  const decFrame = await openStreamFrame<{ type: string; channel: string; text: string }>(
    phoneKey,
    { device_id: deviceId, stream_id: "stream01", expected_seq: 1 },
    streamFrame,
  );
  assert.deepEqual(decFrame, { type: "notify", channel: "", text: "hello" });

  const ctrl1: AbortController = new AbortController();
  const ctrl2: AbortController = new AbortController();
  const ctrlRemoved: AbortController = new AbortController();
  devices.registerStream(deviceId, ctrl1);
  devices.registerStream(deviceId, ctrl2);
  const unregister: () => void = devices.registerStream(deviceId, ctrlRemoved);
  unregister();

  devices.flushReplayFloors();
  const restarted: MobileDevices = new MobileDevices({ file, secrets, now: () => clock });
  assert.equal(restarted.publicUrl(), "https://work-pc.tailnet.ts.net");
  assert.equal(restarted.status().devices.length, 1);
  assert.equal(restarted.status().devices[0].last_seen_at, clock);

  await assert.rejects(() => restarted.openDeviceEnvelope("c2s:rpc", env2), ReplayError);
  const env3 = await sealEnvelope(
    phoneKey,
    { device_id: deviceId, dir: "c2s:rpc", seq: 3, ts: clock },
    { ok: 3 },
  );
  const opened3 = await restarted.openDeviceEnvelope<{ ok: number }>("c2s:rpc", env3);
  assert.equal(opened3.seq, 3);
  assert.deepEqual(opened3.payload, { ok: 3 });

  const env70 = await sealEnvelope(
    phoneKey,
    { device_id: deviceId, dir: "c2s:rpc", seq: 70, ts: clock },
    { ok: 70 },
  );
  await restarted.openDeviceEnvelope("c2s:rpc", env70);
  const reloadedAfterAutoFlush: MobileDevices = new MobileDevices({
    file,
    secrets,
    now: () => clock,
  });
  await assert.rejects(
    () => reloadedAfterAutoFlush.openDeviceEnvelope("c2s:rpc", env70),
    ReplayError,
  );

  assert.equal(restarted.rename("nonexistent", "Nope"), false);
  assert.throws(() => restarted.rename(deviceId, "   "), MobilePairError);
  assert.equal(restarted.rename(deviceId, "Pixel 9"), true);
  assert.equal(restarted.status().devices[0].name, "Pixel 9");

  assert.equal(ctrl1.signal.aborted, false);
  assert.equal(ctrl2.signal.aborted, false);
  assert.equal(devices.revoke(deviceId), true);
  assert.equal(devices.revoke(deviceId), false);
  assert.equal(ctrl1.signal.aborted, true);
  assert.equal(ctrl2.signal.aborted, true);
  assert.equal(ctrlRemoved.signal.aborted, false);
  assert.equal(secrets.has(`mobile.device_key:${deviceId}`), false);
  assert.equal(devices.status().devices.length, 0);

  const env71 = await sealEnvelope(
    phoneKey,
    { device_id: deviceId, dir: "c2s:rpc", seq: 71, ts: clock },
    { ok: 71 },
  );
  await assert.rejects(() => devices.openDeviceEnvelope("c2s:rpc", env71), MobileAuthError);
  await assert.rejects(() => restarted.openDeviceEnvelope("c2s:rpc", env71), MobileAuthError);
});

test("test_MobileDevices_closeAllStreams_aborts_registered_controllers", async () => {
  const dir: string = temporaryFolder();
  const file: string = path.join(dir, "mobile.json");
  const secrets: Secrets = Secrets.inHome(dir);
  const devices: MobileDevices = new MobileDevices({ file, secrets });
  devices.setPublicUrl("https://work-pc.tailnet.ts.net");

  const started = await devices.startPairing("https://mobile.example.com", "work-pc");
  const payload: PairingPayload = decodePairPayload(started.pair_url, "https://mobile.example.com");
  const phone = await generateEcdhKeyPair();
  const reply = await devices.finishPairing(
    { version: 1, token: payload.token, pub: b64uEncode(phone.publicRaw), device_name: "Phone" },
    "work-pc",
  );

  const ctrlA: AbortController = new AbortController();
  const ctrlB: AbortController = new AbortController();
  devices.registerStream(reply.device_id, ctrlA);
  devices.registerStream(reply.device_id, ctrlB);

  const unknownCtrl: AbortController = new AbortController();
  devices.registerStream("unknown_id", unknownCtrl);
  assert.equal(unknownCtrl.signal.aborted, true);

  devices.closeAllStreams();
  assert.equal(ctrlA.signal.aborted, true);
  assert.equal(ctrlB.signal.aborted, true);
});
