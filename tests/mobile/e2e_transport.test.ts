import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { test } from "node:test";
import {
  IndexedDbKeyVault,
  MemoryKeyVault,
  type MinimalIdbDatabase,
  type MinimalIdbFactory,
  type MinimalIdbObjectStore,
  type MinimalIdbOpenRequest,
  type MinimalIdbRequest,
  type MinimalIdbTransaction,
} from "../../mobile/src/keystore.ts";
import type { Machine } from "../../mobile/src/machines.ts";
import {
  completePairing,
  E2eTransport,
  parsePairingLink,
  parsePairingPayload,
} from "../../mobile/src/transport.ts";
import { FakeBrain } from "../../src/brains/brain.ts";
import { type BrainRequest, type BrainResult, newBrainResult } from "../../src/core/domain.ts";
import type {
  ChannelMsg,
  E2eEnvelope,
  E2eRpcResponse,
  E2eStreamFrame,
  E2eStreamOpen,
  PairingFinishBody,
  PairingFinishReply,
  PairingPayload,
  PairingStartBody,
  ProjectRow,
} from "../../src/core/wire.ts";
import {
  b64uDecode,
  b64uEncode,
  deriveDeviceKeyBytes,
  importAesKey,
  openEnvelope,
  sasCode,
  sealEnvelope,
  sealStreamFrame,
} from "../../src/std/e2e.ts";
import { personalApp, startServer, tmpDir } from "../support/helpers.ts";
import { freshHome } from "../support/lobby_kit.ts";

const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

const realDir = (): string => realpathSync.native(tmpDir());

class EchoBrain extends FakeBrain {
  override async run(request: BrainRequest): Promise<BrainResult> {
    this.requests.push(request);
    if (!request.claude_code) {
      return newBrainResult({ session_id: "s-route", text: "", structured: ROUTE });
    }
    return newBrainResult({ session_id: "s-dev", text: "done" });
  }
}

/**
 * In-process fetch adapter that forwards requests for `publicUrl` over loopback to the real
 * `startServer(app)` with realistic reverse-proxy headers (`Host`, `Origin`, `X-Forwarded-For`),
 * supporting streaming SSE responses and `AbortSignal` cancellation.
 */
function makeProxyFetch(serverUrl: string, publicUrl: string, mobileOrigin: string): typeof fetch {
  const { port } = new URL(serverUrl);
  const publicHost = new URL(publicUrl).host;

  return (input, init) => {
    const rawUrl =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(rawUrl);
    const reqPath = `${parsed.pathname}${parsed.search}`;
    const method = init?.method ?? "GET";
    const headers: Record<string, string> = {
      host: publicHost,
      origin: mobileOrigin,
      "x-forwarded-for": "100.64.0.9",
      "x-forwarded-host": publicHost,
    };

    if (init?.headers) {
      const entries =
        init.headers instanceof Headers
          ? Array.from(init.headers.entries())
          : Array.isArray(init.headers)
            ? init.headers
            : Object.entries(init.headers);
      for (const [k, v] of entries) {
        if (v !== undefined) headers[k.toLowerCase()] = v;
      }
    }

    const bodyText = typeof init?.body === "string" ? init.body : undefined;
    if (bodyText !== undefined) {
      headers["content-length"] = String(Buffer.byteLength(bodyText));
    }

    return new Promise<Response>((resolve, reject) => {
      if (init?.signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }

      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: Number(port),
          method,
          path: reqPath,
          headers,
        },
        (res) => {
          const responseHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === "string") responseHeaders.set(k, v);
            else if (Array.isArray(v)) responseHeaders.set(k, v.join(", "));
          }

          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              res.on("data", (chunk: Buffer) => {
                controller.enqueue(new Uint8Array(chunk));
              });
              res.on("end", () => {
                try {
                  controller.close();
                } catch {
                  // already closed/errored
                }
              });
              res.on("close", () => {
                try {
                  controller.close();
                } catch {
                  // already closed/errored
                }
              });
              res.on("error", (err) => {
                try {
                  controller.error(err);
                } catch {
                  // already closed/errored
                }
              });
            },
            cancel() {
              req.destroy();
              res.destroy();
            },
          });

          resolve(
            new Response(stream, {
              status: res.statusCode ?? 500,
              headers: responseHeaders,
            }),
          );
        },
      );

      const onAbort = (): void => {
        req.destroy();
        reject(new DOMException("Aborted", "AbortError"));
      };
      init?.signal?.addEventListener("abort", onAbort, { once: true });
      req.on("error", (err) => {
        init?.signal?.removeEventListener("abort", onAbort);
        reject(err);
      });
      req.on("response", () => {
        init?.signal?.removeEventListener("abort", onAbort);
      });

      if (bodyText !== undefined) req.write(bodyText);
      req.end();
    });
  };
}

/** Minimal in-memory IndexedDB fake implementing the structural IDB contract for offline tests. */
function makeFakeIndexedDb(): MinimalIdbFactory {
  const stores = new Map<string, Map<string, unknown>>();

  interface MutableIdbRequest<T> extends MinimalIdbRequest<T> {
    result: T;
    error: unknown;
  }

  const makeReq = <T>(): MutableIdbRequest<T> => ({
    result: undefined as unknown as T,
    error: null,
    onsuccess: null,
    onerror: null,
  });

  const db: MinimalIdbDatabase = {
    objectStoreNames: {
      contains: (name: string) => stores.has(name),
    },
    createObjectStore(name: string) {
      if (!stores.has(name)) stores.set(name, new Map());
    },
    transaction(storeName: string, _mode: "readonly" | "readwrite"): MinimalIdbTransaction {
      const backing = stores.get(storeName);
      if (!backing) throw new Error(`missing object store ${storeName}`);

      let pendingOps = 0;
      let completed = false;
      const maybeComplete = (): void => {
        if (completed || pendingOps > 0) return;
        queueMicrotask(() => {
          if (completed || pendingOps > 0) return;
          completed = true;
          tx.oncomplete?.();
        });
      };

      const tx: MinimalIdbTransaction = {
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore(): MinimalIdbObjectStore {
          return {
            get(key: string) {
              pendingOps += 1;
              const req = makeReq<unknown>();
              const val = backing.get(key);
              queueMicrotask(() => {
                req.result = val;
                req.onsuccess?.();
                pendingOps -= 1;
                maybeComplete();
              });
              return req;
            },
            put(value: unknown) {
              pendingOps += 1;
              const req = makeReq<unknown>();
              const record = value as { device_id: string };
              queueMicrotask(() => {
                backing.set(record.device_id, record);
                req.result = record.device_id;
                req.onsuccess?.();
                pendingOps -= 1;
                maybeComplete();
              });
              return req;
            },
            delete(key: string) {
              pendingOps += 1;
              const req = makeReq<unknown>();
              queueMicrotask(() => {
                backing.delete(key);
                req.result = undefined;
                req.onsuccess?.();
                pendingOps -= 1;
                maybeComplete();
              });
              return req;
            },
          };
        },
      };
      return tx;
    },
    close() {},
  };

  return {
    open(_name: string, _version?: number): MinimalIdbOpenRequest {
      const req: MinimalIdbOpenRequest = {
        result: db,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        if (stores.size === 0) {
          req.onupgradeneeded?.();
        }
        req.onsuccess?.();
      });
      return req;
    },
  };
}

test("test_KeyVault_serializes_concurrent_allocateSeq_for_Memory_and_IndexedDB", async () => {
  const raw = new Uint8Array(32).fill(7);
  const key = await importAesKey(raw, false);
  assert.equal(key.extractable, false);

  for (const [label, vault] of [
    ["MemoryKeyVault", new MemoryKeyVault()],
    ["IndexedDbKeyVault", new IndexedDbKeyVault({ indexedDB: makeFakeIndexedDb() })],
  ] as const) {
    assert.equal(await vault.get("missing"), null, label);
    assert.equal(await vault.allocateSeq("missing"), null, label);

    await vault.put({ device_id: "dev1", key, next_seq: 1 });
    const loaded = await vault.get("dev1");
    assert.ok(loaded !== null, label);
    assert.equal(loaded.device_id, "dev1", label);
    assert.equal(loaded.key.extractable, false, label);
    assert.equal(loaded.next_seq, 1, label);

    // Concurrent allocateSeq calls must return strictly distinct 1, 2, 3, 4, 5
    const allocated = await Promise.all([
      vault.allocateSeq("dev1"),
      vault.allocateSeq("dev1"),
      vault.allocateSeq("dev1"),
      vault.allocateSeq("dev1"),
      vault.allocateSeq("dev1"),
    ]);
    assert.deepEqual(
      allocated.map((a) => a?.seq),
      [1, 2, 3, 4, 5],
      label,
    );

    const after = await vault.get("dev1");
    assert.equal(after?.next_seq, 6, label);

    await vault.remove("dev1");
    assert.equal(await vault.get("dev1"), null, label);
  }
});

test("test_parsePairingPayload_and_parsePairingLink_validate_all_formats_and_reject_query_or_corrupt", () => {
  const token = b64uEncode(new Uint8Array(32).fill(0xab));
  const pubBytes = new Uint8Array(65).fill(0x22);
  pubBytes[0] = 0x04;
  const pub = b64uEncode(pubBytes);

  const validPayload: PairingPayload = {
    v: 1,
    url: "https://pc.tailnet.ts.net/",
    name: "  Work PC  ",
    token,
    pub,
  };
  const encoded = b64uEncode(new TextEncoder().encode(JSON.stringify(validPayload)));
  const expected: PairingPayload = {
    v: 1,
    url: "https://pc.tailnet.ts.net",
    name: "Work PC",
    token,
    pub,
  };

  assert.deepEqual(parsePairingPayload(encoded), expected);
  assert.deepEqual(parsePairingLink(`https://mobile.example.com/#pair=${encoded}`), expected);
  assert.deepEqual(parsePairingLink(`  #pair=${encoded}  `), expected);
  assert.deepEqual(parsePairingLink(`pair=${encoded}`), expected);
  assert.deepEqual(parsePairingLink(encoded), expected);

  // Query string ?pair= MUST be rejected (secrets travel only in #fragment)
  assert.equal(parsePairingLink(`https://mobile.example.com/?pair=${encoded}`), null);
  assert.equal(parsePairingLink("https://mobile.example.com/#other=123"), null);
  assert.equal(parsePairingLink(""), null);
  assert.equal(parsePairingPayload("not-valid-base64!!!"), null);

  // Invalid fields rejected
  const badVariants: Record<string, unknown>[] = [
    { ...validPayload, v: 2 },
    { ...validPayload, url: "http://192.168.1.5:8765" },
    { ...validPayload, name: "   " },
    { ...validPayload, token: b64uEncode(new Uint8Array(16)) },
    { ...validPayload, pub: b64uEncode(new Uint8Array(65).fill(0x02)) },
    { ...validPayload, pub: b64uEncode(new Uint8Array(32)) },
  ];
  for (const bad of badVariants) {
    const enc = b64uEncode(new TextEncoder().encode(JSON.stringify(bad)));
    assert.equal(parsePairingPayload(enc), null, JSON.stringify(bad));
  }
});

test("test_completePairing_and_E2eTransport_interoperate_byte_for_byte_with_real_server", async () => {
  freshHome();
  const root = realDir();
  const repoA = path.join(root, "repo-a");
  mkdirSync(repoA, { recursive: true });

  const { app, project: projectA, mobile } = personalApp(root, new EchoBrain(), { repo: repoA });
  assert.ok(mobile !== null);
  const server = await startServer(app);
  const mobileOrigin = "https://mobile.example.com";
  const pcUrl = "https://pc.tailnet.ts.net";
  const proxyFetch = makeProxyFetch(server.url, pcUrl, mobileOrigin);

  try {
    // Enable remote access & public URL locally
    const enableRes = await fetch(`${server.url}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: `/settings remote on ${mobileOrigin}` }),
    });
    assert.equal(enableRes.status, 200);

    const urlRes = await fetch(`${server.url}/api/mobile`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: `/mobile url ${pcUrl}` }),
    });
    assert.equal(urlRes.status, 200);

    // 1. Start pairing on server -> extract pair_url -> parsePairingLink
    const startRes = await fetch(`${server.url}/api/mobile/pair/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(startRes.status, 200);
    const started = (await startRes.json()) as PairingStartBody;
    const payload = parsePairingLink(started.pair_url);
    assert.ok(payload !== null);
    assert.equal(payload.url, pcUrl);

    // 2. completePairing stores non-extractable CryptoKey and matches server SAS
    const vault = new MemoryKeyVault();
    const paired = await completePairing({
      payload,
      deviceName: "Test Phone",
      vault,
      fetchFn: proxyFetch,
    });
    assert.equal(paired.ok, true);
    if (!paired.ok) return;

    const stored = await vault.get(paired.device_id);
    assert.ok(stored !== null);
    assert.equal(stored.key.extractable, false);
    assert.equal(stored.next_seq, 1);

    const serverDevices = mobile.status().devices;
    assert.equal(serverDevices.length, 1);
    assert.equal(paired.device_id, serverDevices[0].id);
    assert.equal(paired.sas, serverDevices[0].sas);
    assert.equal(paired.url, pcUrl);

    // 3. Create E2eTransport for the paired machine
    const machine: Machine = {
      id: "m-paired",
      name: paired.host,
      url: paired.url,
      added_at: 1_700_000_000,
      device_id: paired.device_id,
      sas: paired.sas,
    };
    const transport = new E2eTransport({
      machine,
      vault,
      fetchFn: proxyFetch,
    });

    // Parallel encrypted RPCs: GET /api/projects + POST /api/lobby
    const [projectsRes, lobbyRes] = await Promise.all([
      transport.request<ProjectRow[]>({ method: "GET", path: "/api/projects" }),
      transport.request<{ ok?: boolean }>({
        method: "POST",
        path: "/api/lobby",
        repo: repoA,
        body: { text: "Xin chào từ điện thoại", chat: "web:mob00001" },
      }),
    ]);
    assert.equal(projectsRes.ok, true);
    if (projectsRes.ok) {
      assert.ok(projectsRes.body.some((r) => r.repo === projectA.repo));
    }
    assert.equal(lobbyRes.ok, true);
    await projectA.orch.waitIdle();
    assert.ok(
      projectA.log
        .load("web:mob00001")
        .some((m) => m.type === "human" && m.text === "Xin chào từ điện thoại"),
    );

    // Inner 403 error from blocked route maps cleanly to { ok: false, status: 403 }
    const forbiddenRes = await transport.request({ method: "GET", path: "/api/secrets" });
    assert.equal(forbiddenRes.ok, false);
    if (!forbiddenRes.ok) {
      assert.equal(forbiddenRes.status, 403);
      assert.equal(forbiddenRes.error, "route not allowed for mobile");
    }

    // Encrypted blob() round-trips exact PNG bytes
    const pngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52, 0xff, 0x00, 0xab, 0xcd,
    ]);
    assert.ok(projectA.orch.shots !== null);
    const shotDir = path.join(projectA.orch.shots, "cafe1234");
    mkdirSync(shotDir, { recursive: true });
    writeFileSync(path.join(shotDir, "home.png"), pngBytes);

    const shotRes = await transport.blob("/api/features/cafe1234/shots/home.png", repoA);
    assert.equal(shotRes.ok, true);
    if (shotRes.ok) {
      assert.equal(shotRes.body.type, "image/png");
      assert.deepEqual(new Uint8Array(await shotRes.body.arrayBuffer()), pngBytes);
    }

    // Encrypted stream() receives decrypted Vietnamese ChannelMsg
    const opened = Promise.withResolvers<void>();
    const gotMsg = Promise.withResolvers<ChannelMsg>();
    const gotErr = Promise.withResolvers<string>();
    const closeStream = transport.stream(repoA, {
      onOpen: () => opened.resolve(),
      onMessage: (msg) => gotMsg.resolve(msg),
      onError: (err) => gotErr.resolve(err),
    });

    await opened.promise;
    const vietText = "Triển khai xong — kiểm tra ảnh chụp màn hình!";
    projectA.channels.push({ type: "notify", channel: "web:mob00001", text: vietText });

    const received = await gotMsg.promise;
    assert.equal(received.type, "notify");
    if (received.type === "notify") {
      assert.equal(received.channel, "web:mob00001");
      assert.equal(received.text, vietText);
    }

    // 4. Revoke device on server -> live stream calls onError immediately and next RPC returns 401
    const revokeRes = await fetch(`${server.url}/api/mobile/devices/${paired.device_id}`, {
      method: "DELETE",
    });
    assert.equal(revokeRes.status, 200);

    const streamErr = await Promise.race([
      gotErr.promise,
      new Promise<string>((_, reject) =>
        setTimeout(() => reject(new Error("timed out waiting for stream onError")), 2000),
      ),
    ]);
    assert.ok(streamErr.length > 0);
    closeStream();

    const afterRevoke = await transport.request({ method: "GET", path: "/api/projects" });
    assert.deepEqual(afterRevoke, {
      ok: false,
      status: 401,
      error: "Device revoked — pair again",
    });
  } finally {
    await server.close();
  }
});

test("test_E2eTransport_rejects_unpaired_machines_mismatched_rpc_seq_and_tampered_or_reordered_stream_frames", async () => {
  const vault = new MemoryKeyVault();
  let networkHits = 0;
  const countingFetch: typeof fetch = async () => {
    networkHits += 1;
    return new Response("{}", { status: 200 });
  };

  // Unpaired machine (device_id: null) refuses without touching network
  const unpaired: Machine = {
    id: "m-unpaired",
    name: "Old Phase 1 PC",
    url: "https://old.tailnet.ts.net",
    added_at: 1_700_000_000,
    device_id: null,
    sas: null,
  };
  const unpairedTransport = new E2eTransport({
    machine: unpaired,
    vault,
    fetchFn: countingFetch,
  });
  assert.deepEqual(await unpairedTransport.request({ method: "GET", path: "/api/status" }), {
    ok: false,
    status: 401,
    error: "Pairing required",
  });
  assert.equal(networkHits, 0);

  // Set up a paired key in vault
  const rawKey = new Uint8Array(32).fill(0x55);
  const key = await importAesKey(rawKey, false);
  const deviceId = "aabbccddeeff0011";
  await vault.put({ device_id: deviceId, key, next_seq: 1 });

  const machine: Machine = {
    id: "m-paired",
    name: "Work PC",
    url: "https://pc.tailnet.ts.net",
    added_at: 1_700_000_000,
    device_id: deviceId,
    sas: "ABC-DEF",
  };

  // Mismatched response seq in RPC reply is rejected
  const badSeqFetch: typeof fetch = async (_input, init) => {
    const reqEnv = JSON.parse(String(init?.body)) as E2eEnvelope;
    const wrongSeqReply = await sealEnvelope(
      key,
      { device_id: deviceId, dir: "s2c:rpc", seq: reqEnv.seq + 99, ts: Date.now() },
      {
        status: 200,
        content_type: "application/json",
        body: { ok: true },
      } satisfies E2eRpcResponse,
    );
    return new Response(JSON.stringify(wrongSeqReply), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const tBadSeq = new E2eTransport({ machine, vault, fetchFn: badSeqFetch });
  const badSeqRes = await tBadSeq.request({ method: "GET", path: "/api/status" });
  assert.equal(badSeqRes.ok, false);

  // Helper to test stream rejection on reordered or tampered frames
  const runStreamCase = async (
    makeFrames: (streamId: string) => Promise<E2eStreamFrame[]>,
  ): Promise<{ messages: ChannelMsg[]; errors: string[] }> => {
    const streamFetch: typeof fetch = async (_input, init) => {
      const env = JSON.parse(String(init?.body)) as E2eEnvelope;
      const opened = await openEnvelope<E2eStreamOpen>(key, "c2s:stream", env);
      const frames = await makeFrames(opened.stream_id);
      const enc = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const frame of frames) {
            controller.enqueue(enc.encode(`data: ${JSON.stringify(frame)}\r\n\r\n`));
          }
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    };

    const transport = new E2eTransport({ machine, vault, fetchFn: streamFetch });
    const messages: ChannelMsg[] = [];
    const errors: string[] = [];
    const done = Promise.withResolvers<void>();
    transport.stream("/repo", {
      onMessage: (msg) => messages.push(msg),
      onError: (err) => {
        errors.push(err);
        done.resolve();
      },
    });
    await done.promise;
    await new Promise((r) => setTimeout(r, 20));
    return { messages, errors };
  };

  // Case A: Reordered frame (seq 2 arrives when seq 1 is expected) -> onError fires, onMessage NEVER called
  const reordered = await runStreamCase(async (streamId) => {
    const f2 = await sealStreamFrame(key, { device_id: deviceId, stream_id: streamId, seq: 2 }, {
      type: "notify",
      channel: "",
      text: "reordered",
    } satisfies ChannelMsg);
    const f1 = await sealStreamFrame(key, { device_id: deviceId, stream_id: streamId, seq: 1 }, {
      type: "notify",
      channel: "",
      text: "late first",
    } satisfies ChannelMsg);
    return [f2, f1];
  });
  assert.deepEqual(reordered.messages, []);
  assert.equal(reordered.errors.length, 1);

  // Case B: Tampered ciphertext frame -> onError fires, onMessage NEVER called
  const tampered = await runStreamCase(async (streamId) => {
    const f1 = await sealStreamFrame(key, { device_id: deviceId, stream_id: streamId, seq: 1 }, {
      type: "notify",
      channel: "",
      text: "authentic",
    } satisfies ChannelMsg);
    const bad: E2eStreamFrame = { ...f1, ct: `${f1.ct.slice(0, -2)}AA` };
    return [bad];
  });
  assert.deepEqual(tampered.messages, []);
  assert.equal(tampered.errors.length, 1);
});

test("test_E2eTransport_stream_emits_single_onError_and_suppresses_post_error_messages_on_reader_failure", async () => {
  const vault = new MemoryKeyVault();
  const key = await importAesKey(new Uint8Array(32).fill(0x66), false);
  const deviceId = "1122334455667788";
  await vault.put({ device_id: deviceId, key, next_seq: 1 });

  const machine: Machine = {
    id: "m-stream-err",
    name: "Work PC",
    url: "https://pc.tailnet.ts.net",
    added_at: 1_700_000_000,
    device_id: deviceId,
    sas: "ABC-DEF",
  };

  for (const mode of ["valid-queued", "tampered-queued"] as const) {
    const streamFetch: typeof fetch = async (_input, init) => {
      const env = JSON.parse(String(init?.body)) as E2eEnvelope;
      const opened = await openEnvelope<E2eStreamOpen>(key, "c2s:stream", env);
      const sealed = await sealStreamFrame(
        key,
        { device_id: deviceId, stream_id: opened.stream_id, seq: 1 },
        { type: "notify", channel: "", text: "queued before reset" } satisfies ChannelMsg,
      );
      const frame: E2eStreamFrame =
        mode === "tampered-queued" ? { ...sealed, ct: `${sealed.ct.slice(0, -2)}AA` } : sealed;
      const chunk = new TextEncoder().encode(`data: ${JSON.stringify(frame)}\r\n\r\n`);

      let pullCount = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pullCount === 0) {
            pullCount += 1;
            controller.enqueue(chunk);
          } else {
            controller.error(new Error("socket reset"));
          }
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    };

    const transport = new E2eTransport({ machine, vault, fetchFn: streamFetch });
    const events: string[] = [];
    const errors: string[] = [];
    const firstError = Promise.withResolvers<void>();

    transport.stream("/repo", {
      onMessage: () => events.push("message"),
      onError: (err) => {
        events.push(`error:${err}`);
        errors.push(err);
        firstError.resolve();
      },
    });

    await firstError.promise;
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(errors.length, 1, `${mode}: onError must fire exactly once`);
    const errIdx = events.findIndex((e) => e.startsWith("error:"));
    assert.ok(errIdx >= 0, mode);
    assert.deepEqual(
      events.slice(errIdx + 1),
      [],
      `${mode}: no onMessage or duplicate onError may fire after stream error`,
    );
  }
});

test("test_completePairing_rejects_mismatched_sas_without_persisting_key", async () => {
  const tokenBytes = new Uint8Array(32).fill(0x11);
  const token = b64uEncode(tokenBytes);
  const pcKeyPair = await globalThis.crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const pcPubRaw = new Uint8Array(
    await globalThis.crypto.subtle.exportKey("raw", pcKeyPair.publicKey),
  );
  const payload: PairingPayload = {
    v: 1,
    url: "https://pc.tailnet.ts.net",
    name: "PC",
    token,
    pub: b64uEncode(pcPubRaw),
  };

  const deviceId = "deadbeef00112233";
  const vault = new MemoryKeyVault();
  const fakeFetch: typeof fetch = async (_input, init) => {
    const reqBody = JSON.parse(String(init?.body)) as PairingFinishBody;
    const phonePubRaw = b64uDecode(reqBody.pub);
    const rawKey = await deriveDeviceKeyBytes(
      pcKeyPair.privateKey,
      phonePubRaw,
      tokenBytes,
      deviceId,
    );
    const sharedKey = await importAesKey(rawKey, false);
    rawKey.fill(0);

    const confirm = await sealEnvelope(
      sharedKey,
      { device_id: deviceId, dir: "s2c:confirm", seq: 1, ts: Date.now() },
      { ok: true, host: "PC", device_id: deviceId },
    );
    const realSas = await sasCode(token, payload.pub, reqBody.pub, deviceId);
    const wrongSas = realSas === "ZZZ-ZZZ" ? "AAA-AAA" : "ZZZ-ZZZ";

    const reply: PairingFinishReply = {
      v: 1,
      device_id: deviceId,
      host: "PC",
      sas: wrongSas,
      confirm,
    };
    return new Response(JSON.stringify(reply), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const res = await completePairing({
    payload,
    deviceName: "Phone",
    vault,
    fetchFn: fakeFetch,
  });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.error, "Pairing verification code mismatch.");
  }
  assert.equal(await vault.get(deviceId), null);
});
