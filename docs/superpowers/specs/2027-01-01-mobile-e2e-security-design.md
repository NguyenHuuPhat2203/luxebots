# Design: Mobile E2E Encryption, QR Pairing & Local-Route Lockdown (Phase 2)

**Date:** 2027-01-01
**Status:** Ready for approval (passed builder check)
**Context:** Phase 2 of the two-phase SDLC delivery for the `luxebots` multi-machine mobile PWA (building on Phase 1, `docs/superpowers/specs/2026-12-31-mobile-app-design.md`). Phase 1 shipped the standalone `mobile/` PWA with a clean `MachineTransport` seam and live-toggled `RemoteGate`. Phase 2 locks all existing `/api/*` routes strictly back to localhost, introduces zero-typing QR pairing with a 5-minute (`300s`) single-use ticket, stores per-device keys in `core/secrets.ts` (PC) and non-extractable IndexedDB `CryptoKey`s (phone), and encrypts every mobile RPC, binary screenshot, and SSE stream frame end-to-end with ECDH P-256 + HKDF-SHA256 + AES-256-GCM.

---

## 1. Purpose and Rationale

In Phase 1, enabling **Mobile access** on a computer opened its existing `/api/*` endpoints to configured HTTPS origins over a private network (Tailscale Serve / reverse proxy) without cryptographic device identity or payload encryption. While useful for building and verifying the mobile UX, that leaves three real-world security gaps:

1. **TLS termination visibility:** Reverse proxies and tunnels (Cloudflare Tunnel, shared reverse proxies, Tailscale Funnels) terminate TLS outside `luxebots`, allowing an intermediary to inspect source code diffs, prompts, and agent output.
2. **Unauthenticated remote surface:** Any client able to reach the tunneled URL (or send a matching `Origin` header) can invoke `/api/lobby`, `/api/settings`, or `/api/secrets` without proving it is the owner's paired phone.
3. **Manual setup friction:** Typing HTTPS URLs and credentials on a phone keyboard is slow and error-prone.

Phase 2 closes all three gaps with **zero new third-party dependencies** by sharing one pure Web Crypto E2E module (`src/std/e2e.ts`) between Node 24 and mobile browsers, locking every original route back to localhost, and pairing phones by scanning a pure SVG QR code with the phone's native camera.

---

## 2. Scope

### Goals (Phase 2)
- **Strict Local-Route Lockdown:** Return all original routes (`/`, `/assets/*`, `/api/*`, `/v1/chat/completions`) AND local-only mobile management routes (`/api/mobile`, `/api/mobile/pair/start`, `/api/mobile/devices/:id`) to strict loopback-only access — rejecting foreign `Host` headers, cross-origin writes, AND any proxied request carrying `X-Forwarded-For` or `X-Forwarded-Host` (even if a proxy rewrites `Host` to `127.0.0.1`).
- **Exactly 3 Remote HTTPS Endpoints:** Expose ONLY `POST /api/mobile/pair/finish`, `POST /api/mobile/rpc`, and `POST /api/mobile/stream` (plus `OPTIONS` preflight on those 3 paths) when remote access is enabled and `Origin` matches the configured allowlist.
- **Zero-Typing QR Pairing (5-minute TTL):**
  - Owner clicks **Pair new phone** in Desktop `Settings › Connections › Mobile access` (or runs `/mobile pair`).
  - PC generates a single-use `PairingTicket` valid for **300 seconds (5 minutes)** (generous for poor mobile connections), renders a **pure SVG QR code** (`src/std/qr.ts`, zero deps) encoding `https://<mobile-origin>/#pair=<base64url-payload>`, and provides a **Copy pairing link** fallback.
  - Because `#pair=...` is a URL fragment, scanning with the phone's native iOS/Android Camera opens the deployed HTTPS PWA without ever transmitting the pairing token or public key to the static web host.
  - Both PC and phone derive a unique 256-bit per-device key via **ECDH P-256 + HKDF-SHA256** and display a matching **6-character Short Authentication String (SAS)** (e.g. `K7M-4PX`) so the owner can visually verify no MITM occurred.
- **Per-Device Key Isolation & Instant Revocation:**
  - PC stores each phone's key in `<home>/secrets.json` via `core/secrets.ts` under scoped name `mobile.device_key:<device_id>` (mode `0600`, never in `mobile.json`, logs, errors, or API status).
  - PC stores non-secret device metadata (`id`, `name`, `created_at`, `last_seen_at`, `sas`, `replay_floor`) in `<home>/mobile.json` via atomic `writeJson`.
  - Phone stores its symmetric `CryptoKey` in **IndexedDB** with `extractable: false` (never written to `localStorage`).
  - Revoking a device from Desktop UI or `/mobile revoke <id>` deletes its secret key, removes its metadata, and **immediately aborts all active SSE streams** belonging to that device.
- **End-to-End Encrypted RPC, Binary Screenshots & SSE Streams:**
  - Every request/response on `POST /api/mobile/rpc` and every event frame on `POST /api/mobile/stream` is encrypted with **AES-256-GCM** using a fresh 96-bit random nonce, structured AAD binding `(v, device_id, direction, seq, endpoint/stream_id)`, and sliding-window + timestamp-freshness anti-replay (`ReplayGuard`).
  - Decrypted RPC requests dispatch **in-process** (`dispatchLocal`) strictly against an explicit **Mobile Route Allowlist** — blocking sensitive admin routes (`/api/secrets`, `/api/account`, `/api/mcp`, `/api/git`, `/api/connections`, `/api/export`, `/api/memory`, `/api/routines`, `POST /api/settings`, `POST /api/project`, `/v1/chat/completions`) even for a compromised paired phone.
  - Binary responses (QA screenshots from `GET /api/features/<id>/shots/<name>`) travel base64-encoded inside the encrypted `E2eRpcResponse` envelope so screenshots are equally E2E-protected.
- **Seamless Phase 1 Upgrade Path:**
  - `E2eTransport` implements the existing `MachineTransport` interface (`mobile/src/transport.ts`), requiring zero rewrites to `Fleet`, `ProjectSession`, or chat/diff/slip screens.
  - Machines saved during Phase 1 without a paired `device_id` appear in `FleetHub` with a clear **"Pair required"** state and a 1-tap **Pair** trigger (no unencrypted remote fallback).

### Non-Goals (Out of Scope for Phase 2)
- **Central zero-knowledge relay server:** Direct HTTPS per PC (Tailscale Serve / Cloudflare Tunnel / reverse proxy) remains the transport model.
- **Signal Double Ratchet / per-message forward secrecy:** Per-device static 256-bit keys with fresh 96-bit nonces + easy re-pair/revocation provide clean reliability across concurrent HTTP RPCs and browser reloads without fragile ratchet state.
- **In-app WebRTC camera QR scanner:** Native phone Camera scanning `#pair=<payload>` works on both iOS Safari and Android Chrome with zero camera permissions or scanner libraries; a paste-link input serves as the manual fallback.
- **PIN / biometric app-lock on the mobile browser:** Phone OS screen lock + non-extractable IndexedDB keys protect the device; in-app PIN lock can be added later if needed.
- **Company server (`luxebots serve`) mobile pairing:** Phase 2 targets personal installs (`users === null`), matching Phase 1.

### Anti-Goals (Must Never Happen)
- **Never expose unencrypted `/api/*` remotely once Phase 2 lands:** No "disable E2E" toggle for remote hosts; local routes must refuse any proxied (`X-Forwarded-For` / `X-Forwarded-Host`) or non-local `Host` request.
- **Never write raw keys to `localStorage`, `<home>/mobile.json`, logs, errors, URL query strings, or `GET /api/mobile`:** PC keys live exclusively in `core/secrets.ts`; phone keys live exclusively in IndexedDB (`extractable: false`).
- **Never send pairing secrets in HTTP requests to the static PWA host:** Pairing payload always travels in the URL `#fragment` (`#pair=...`), never in `?query` parameters.
- **Never add third-party npm packages:** Use only native Web Crypto (`globalThis.crypto.subtle` in Node 24 & browsers), IndexedDB, and pure TypeScript SVG QR generation.
- **Never allow a paired phone to invoke blocked admin/secret routes** via `/api/mobile/rpc` (enforced by explicit allowlist before `dispatchLocal`).

---

## 3. Threat Model & Security Invariants

| Threat | Mitigation in Phase 2 |
| --- | --- |
| **TLS-terminating proxy / tunnel reads prompts, code diffs, or screenshots** | Every RPC body, response, binary screenshot, and SSE `ChannelMsg` is encrypted end-to-end with AES-256-GCM using a device key known only to the PC and that paired phone. |
| **Misconfigured tunnel exposes unauthenticated desktop UI or `/api/secrets`** | `RemoteGate` locks all non-`/api/mobile/{pair/finish,rpc,stream}` paths to `LocalOnly` (refusing foreign `Host` AND any `X-Forwarded-For` / `X-Forwarded-Host` header). |
| **Stolen/lost paired phone** | Owner clicks **Revoke** on PC (or `/mobile revoke <id>`): `mobile.device_key:<id>` is deleted from `secrets.json` and all live SSE streams for that `device_id` abort immediately. |
| **Compromised paired phone tries to steal PC API keys, pivot to arbitrary folders, or change server settings** | `/api/mobile/rpc` checks decrypted `(method, path)` against `MOBILE_ALLOWLIST` before `dispatchLocal`, restricts `repo` strictly to already-known projects (`projects.known("")`), and runs `POST /api/lobby` with `via: "mobile"` which enforces an explicit `MOBILE_COMMANDS` allowlist (blocking `/mcp`, `/settings`, `/secret`, `/login`, `/logout`, `/trust`, `/export`, `/git`, `/inbox`, `/routine`, `/memory`, `/mobile`, etc.). |
| **Attacker intercepts and replays an encrypted `POST /api/lobby` or `/api/slips/answer`** | Each envelope binds `(v, device_id, dir, seq, path, ts)` in AES-GCM AAD; `ReplayGuard` rejects duplicate/stale `seq` (128-slot sliding window + persisted `replay_floor`) AND envelopes outside `±5 min` clock window (`|now - ts| > 300_000`). |
| **Brute-forcing a pairing ticket while open** | 256-bit cryptographically random `token` (32 bytes), single-use (consumed atomically on first valid attempt), hard 5-minute (`300s`) expiration, and per-ticket rate limit (max 5 failed `pair/finish` attempts cancels the ticket immediately). |
| **XSS / casual storage inspection on phone** | Symmetric AES-256-GCM `CryptoKey` is imported with `extractable: false` and stored in IndexedDB (`luxebots-mobile-keys`), never in `localStorage`. |
| **Drive-by browser CSRF from a malicious tab on the owner's PC** | `RemoteGate` requires explicit `Origin` allowlist matching on the 3 remote endpoints and strict `SameOrigin` + `OwnHostOnly` on local routes. |

---

## 4. Cryptographic & Pairing Protocol Specification

All cryptographic primitives live in one shared pure module **`src/std/e2e.ts`** using standard Web Crypto (`globalThis.crypto.subtle` + `globalThis.crypto.getRandomValues`), zero `node:*` imports, so Node 24 (`src/`) and mobile browsers (`mobile/src/`) execute the exact same code byte-for-byte.

### 4.1. Primitives & Constants
- **Protocol version:** `E2E_VERSION = 1`
- **Key exchange:** `ECDH` on `P-256` (100% support across iOS Safari, Android Chrome, desktop browsers, and Node 24)
- **Key derivation:** `HKDF` with `SHA-256`:
  - `salt`: 32-byte pairing `token`
  - `info`: UTF-8 `"luxebots-mobile-e2e-v1|" + device_id`
  - Output: 256-bit AES-GCM device master key `K_dev` (32 bytes)
- **Short Authentication String (SAS):**
  - `SHA-256("luxebots-sas-v1|" + token_b64 + "|" + pc_pub_b64 + "|" + phone_pub_b64 + "|" + device_id)`
  - First 30 bits encoded in 32-character unambiguous Crockford-style alphabet (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, omitting `0/O/1/I`) formatted as `XXX-XXX` (e.g. `K7M-4PX`, ~1-in-1-billion collision).
- **Authenticated Encryption:** `AES-GCM` (256-bit key, 96-bit random nonce per message, 128-bit auth tag).
- **Base64url encoding:** RFC 4648 unpadded (`-`, `_`, no `=`).

### 4.2. Pairing Handshake (5-Minute Single-Use Ticket)

```
PC (Desktop UI / CLI)                         Phone (Deployed HTTPS Mobile PWA)
---------------------                         ---------------------------------
1. Owner clicks "Pair new phone"
   -> POST /api/mobile/pair/start (local only; body: `{ mobile_origin?: string }`)
   -> Requires: `remote.on === true`, `public_url` configured (valid `https://...` or loopback `http://localhost|127.0.0.1|[::1]`), and a concrete non-`*` `mobile_origin` (from body, else first non-`*` entry in `settings.remote().origins`)
   -> Generates:
      - ticket_id (8 hex)
      - token (32 random bytes, b64url)
      - ephemeral ECDH P-256 keypair (pc_priv, pc_pub raw 65B)
      - expires_at = now + 300_000 (5 min)
   -> Returns PairingStartBody:
      { ticket_id, expires_at, qr_svg, pair_url }
      where pair_url =
        `${mobileOrigin}/#pair=${b64url(JSON({ v:1, url:publicUrl, name:host, token, pub:pc_pub_b64 }))}`

2. Owner scans QR with phone's native Camera  -> Phone opens https://<mobileOrigin>/#pair=...
   (or pastes pair_url in PairScreen)            (#fragment never sent to static HTTPS host)
                                              -> Phone clears location.hash immediately after parse
                                              -> Phone generates ephemeral ECDH P-256 (ph_priv, ph_pub)
                                              -> Phone sends POST ${url}/api/mobile/pair/finish
                                                 Body: { v: 1, token, pub: ph_pub_b64, device_name }

3. PC validates:
   - ticket active, not expired (<= 300s), not consumed
   - constant-time compare(token, ticket.token)
     (wrong token increments failed_attempts; >= 5 cancels ticket)
   - consumes ticket atomically (single-use)
   - allocates device_id (16 hex)
   - computes ECDH(pc_priv, ph_pub) -> HKDF -> raw K_dev (32B)
   - computes sas = sasCode(token, pc_pub, ph_pub, device_id)
   - saves `mobile.device_key:<device_id>` in core/secrets.ts (0600)
   - saves device metadata in <home>/mobile.json
   - wipes pc_priv & token from memory
   - responds 200: { v: 1, device_id, host, sas, confirm: seal(K_dev, { ok: true, host, device_id }) }

                                              4. Phone computes ECDH(ph_priv, pc_pub) -> HKDF -> K_dev
                                                 -> Imports K_dev into CryptoKey (extractable: false)
                                                 -> Verifies `confirm` ciphertext decrypts cleanly!
                                                 -> Computes local sas and verifies sas === res.sas
                                                 -> Saves CryptoKey to IndexedDB (`device_id`)
                                                 -> Saves Machine { id, name, url, device_id, sas } to MachineStore
                                                 -> Shows "Paired with <host> — Verify code: K7M-4PX"
```

*Security property:* Even if a passive eavesdropper sees `pair/finish` over a TLS-terminating proxy, they only see `ph_pub` and `device_id`; they do NOT have `pc_priv` or `ph_priv`, so they cannot derive `K_dev`. If an active MITM replaces `ph_pub` during pairing, the 6-character `sas` code displayed on PC and phone will not match, alerting the owner to revoke immediately.

### 4.3. Encrypted RPC Envelope (`POST /api/mobile/rpc`)

**Outer JSON envelope (`E2eEnvelope`, sent in both request and response):**
```ts
export interface E2eEnvelope {
  readonly v: 1;
  readonly device_id: string;
  readonly seq: number;      // positive integer; monotonic per device
  readonly ts: number;       // unix milliseconds (checked within +/- 300_000 ms)
  readonly nonce: string;    // 12 random bytes, base64url
  readonly ct: string;       // AES-256-GCM ciphertext + 16B tag, base64url
}
```
- **AAD (Associated Authenticated Data):** UTF-8 bytes of `v1|${device_id}|${dir}|${seq}|${ts}` where `dir` is `"c2s:rpc"` (request) or `"s2c:rpc"` (response).
- **Decrypted Request Plaintext (`E2eRpcRequest`):**
  ```ts
  export interface E2eRpcRequest {
    readonly method: "GET" | "POST" | "DELETE";
    readonly path: string;     // path + optional ?query, e.g. "/api/changes/diff?chat=web%3A1&file=a.ts"
    readonly repo?: string;    // must match an already-known project in projects.known("") (else encrypted 403)
    readonly body?: unknown;   // JSON request body for POST/DELETE
  }
  ```
- **Decrypted Response Plaintext (`E2eRpcResponse`):**
  ```ts
  export interface E2eRpcResponse {
    readonly status: number;
    readonly content_type: string;
    readonly body?: unknown;   // parsed JSON value when content_type is application/json
    readonly body_b64?: string;// base64 bytes for binary payloads (e.g. image/png QA screenshots)
    readonly text?: string;    // plain text fallback
  }
  ```
- **Outer HTTP status codes:**
  - `200` with encrypted `E2eEnvelope` whenever decryption + authentication succeeded (inner `400`/`404`/`409`/`500` stays hidden inside the encrypted `E2eRpcResponse` so intermediaries cannot even distinguish app-level outcomes!).
  - `401` (`{ error: "unknown or revoked device" }` or `{ error: "decryption failed" }`) when device is unknown/revoked or ciphertext fails GCM tag verification (never distinguishes missing key from bad key beyond a generic auth failure on malformed envelope).
  - `409` (`{ error: "replayed or expired envelope" }`) when `ReplayGuard` or timestamp check fails.

### 4.4. Encrypted SSE Stream (`POST /api/mobile/stream`)

- Phone sends an `E2eEnvelope` (`dir = "c2s:stream"`) whose decrypted plaintext is:
  ```ts
  export interface E2eStreamOpen {
    readonly repo: string;
    readonly stream_id: string; // 16 random hex chars generated by phone for this stream
  }
  ```
- Server validates `device_id`, `ReplayGuard`, timestamp freshness, `folderRefusal(repo)`, AND membership in `projects.known("")` (rejecting unknown directories with `403` so a compromised phone cannot pivot to arbitrary folders on disk), registers an `AbortController` under `device_id` (so revoking the device kills this stream immediately), and responds with `Content-Type: text/event-stream; charset=utf-8` using existing `sse(res, ...)`.
- Each `ChannelMsg` yielded from `project.channels.subscribe()` is encrypted with `K_dev`:
  - `stream_seq` starts at `1` and increments strictly by `1` per event within this stream.
  - AAD: `v1|${device_id}|s2c:stream:${stream_id}|${stream_seq}`
  - Wire `data:` payload is `E2eStreamFrame`: `{ v: 1, seq: stream_seq, nonce, ct }` whose decrypted plaintext is `ChannelMsg`.
- Phone verifies `frame.seq === expectedSeq` (rejecting reordered, dropped, or replayed frames and triggering a clean reconnect + resync!).

### 4.5. Anti-Replay (`ReplayGuard`) & Persistence
- `ReplayGuard` maintains `(highest: number, windowMask: bigint)` over a 128-slot sliding window (`WINDOW_SIZE = 128`) so concurrent mobile RPCs (e.g. `status` + `chats` + `slips` + `features` + `queues` in parallel) arriving slightly out of order all succeed while any duplicate `seq` or `seq <= highest - 128` is rejected with `ReplayError`.
- Each envelope also checks `Math.abs(now() - env.ts) <= 300_000` (5-minute freshness window).
- On the PC, `MobileDevices` persists `replay_floor` per device in `<home>/mobile.json` whenever `highest >= replay_floor + 64` AND on `App.stop()`. On restart, `ReplayGuard` initializes `highest = device.replay_floor` so packets from before restart cannot be replayed.
- On the phone, `seq` starts at `1` per paired device and is persisted monotonically in IndexedDB (or initialized to `Math.max(storedSeq, Date.now())` — wait: using `Math.max(storedSeq + 1, 1)` persisted in IndexedDB, OR advancing past a `replay_floor` cleanly if IndexedDB had a crash before write: starting `seq` at `Math.max(lastSeq + 1, Math.floor(Date.now() / 1000) * 1000)`? Even simpler and zero-sync: persist `nextSeq` in IndexedDB *before* sending — IndexedDB transactions are synchronous-ordered and atomic per device, and advancing in increments of 1 while the PC persists `replay_floor = highest` (never `+ 64` ahead of `highest`!) means `device.replay_floor <= highest < phone.nextSeq` ALWAYS holds after any restart!).

### 4.6. In-Process Mobile Route Allowlist (`MOBILE_ALLOWLIST`)

Only these decrypted `(method, path)` pairs may run through `dispatchLocal` from `POST /api/mobile/rpc`:

| Method | Pattern | Notes |
| --- | --- | --- |
| `GET` | `/api/status` | Machine status & capabilities |
| `GET` | `/api/projects` | Known projects (`waiting`, `running`) |
| `GET` | `/api/chats` | Project task list |
| `GET` | `/api/log` | Chat/feature transcript (`?channel=...`) |
| `POST` | `/api/lobby` | Dispatch task, steer, queue, slash command |
| `POST` | `/api/lobby/stop` | Stop running & queued turns |
| `POST` | `/api/lobby/withdraw` | Withdraw unread steer |
| `GET` | `/api/queues` | Follow-up queues |
| `POST` | `/api/queue/next` | Resume paused queue |
| `POST` | `/api/queue/take` | Take/cancel queued follow-up |
| `GET` | `/api/slips` | Waiting slips |
| `POST` | `/api/slips/answer` | Approve / reject slip |
| `POST` | `/api/copy` | Copy actions (`folder`, `pr`, `mix`, `discard`) |
| `GET` | `/api/changes` | Open change summary |
| `GET` | `/api/changes/diff` | Single-file unified diff |
| `GET` | `/api/features` | Feature summaries |
| `POST` | `/api/features/<id>/(retry\|fix\|cancel\|urgent)` | Feature recovery & urgency |
| `GET` | `/api/features/<id>/shots/<name>` | QA screenshot (`body_b64`) |
| `GET` | `/api/jobs` | Background checks & jobs |
| `POST` | `/api/agents/stop` | Stop subagent or feature task |
| `GET` | `/api/settings` | Read-only model/effort list for QuickDispatch (`POST /api/settings` is **blocked**!) |

Everything else (`/api/secrets`, `/api/account`, `/api/mcp`, `/api/git`, `/api/connections`, `/api/export`, `/api/memory`, `/api/routines`, `/api/scorecard`, `/api/code`, `/api/repo`, `/api/canvas`, `POST /api/settings`, `POST /api/project`, `/api/mobile/*`, `/v1/chat/completions`) is rejected with an encrypted `403 { error: "route not allowed for mobile" }`.

#### Known-Project Repo Boundary *(Design Call)*
Whenever `E2eRpcRequest.repo` or `E2eStreamOpen.repo` is provided, `/api/mobile/rpc` and `/api/mobile/stream` validate `folderRefusal(repo)` **and** verify `resolveReal(repo)` is present in `projects.known("")` (already registered on the PC). Unknown paths return `403 { error: "unknown project: add it on the computer first" }` instead of lazily creating a project on arbitrary directories (`~`, `~/.ssh`, `<home>`).

#### Mobile Slash-Command Allowlist (`via: "mobile"`) *(Design Call)*
Because `POST /api/lobby` executes slash commands as `LOCAL` (`admin: true`), Phase 2 extends `Via` in `src/ui/commands/part.ts` to `"web" | "app" | "mobile"`. Synthetic requests dispatched by `/api/mobile/rpc` pass `via: "mobile"` into `p.commands.run(...)` (`src/ui/routes/chat.ts`), and `Commands.run()` (`src/ui/commands/index.ts`, table in `src/ui/commands/table.ts`) enforces an explicit **`MOBILE_COMMANDS`** allowlist before executing any command:
- **Allowed from mobile chat (`MOBILE_COMMANDS`):** `/help`, `/new`, `/clear`, `/compact`, `/steer`, `/btw`, `/flow`, `/approve`, `/reject`, `/retry`, `/fix`, `/cancel`, `/delete`, `/urgent`, `/subagent`, `/search`, `/learn`, `/retro`, `/stats`.
- **Blocked from mobile chat (returns refusal, never executes):** `/login`, `/logout`, `/status`, `/update`, `/settings`, `/secret`, `/agents`, `/trust`, `/mcp`, `/git`, `/inbox`, `/routine`, `/memory`, `/export`, `/autoresearch`, `/mobile`, `/telegram`, `/discord`, `/slack` (closing `/mcp add` process execution, `/export --raw` secret exfiltration, `/settings approval yolo`, `/trust on`, and credential commands).

#### `public_url` & `mobile_origin` Validation *(Design Call)*
- `public_url` (`/mobile url <url>`) accepts `https://...` (any host) and loopback `http://localhost[:port]` / `http://127.0.0.1[:port]` / `http://[::1][:port]` for local development (matching `validRemoteOrigin` and `normalizeMachineUrl`, rejecting plain LAN `http://192.168...` and non-HTTP schemes).
- `remote.origins` in `settings.json` retains existing `validRemoteOrigin` rules (preserving `*` for local dev CORS tests), while QR generation (`POST /api/mobile/pair/start` and `/mobile pair [origin]`) requires a concrete non-`*` `mobile_origin` (explicit argument/body, or falling back to the first non-`*` entry in `settings.remote().origins`; returning `400` if none is configured or if `remote.on` is `false` or `public_url` is unset).

---

## 5. Module Architecture & Layer Map (`tests/layers.test.ts`)

| Module | Layer (0-indexed) | Responsibility |
| --- | --- | --- |
| `src/core/wire.ts` *(modified)* | 0 | Add Phase 2 wire types: `MobileDeviceView`, `MobileStatus`, `PairingStartBody`, `PairingPayload`, `PairingFinishBody`, `PairingFinishReply`, `E2eEnvelope`, `E2eRpcRequest`, `E2eRpcResponse`, `E2eStreamOpen`, `E2eStreamFrame`. |
| `src/std/qr.ts` *(new)* | 0 | Pure QR code matrix + SVG encoder (`qrMatrix(text)`, `qrSvg(text)` — Byte mode, ECC Level M, Versions 1–12 covering up to ~280 UTF-8 bytes, plenty for `#pair=` URLs ~210 bytes; zero imports, zero dependencies). |
| `src/std/e2e.ts` *(new)* | 1 | Shared pure Web Crypto E2E module (zero `node:*` imports — imported by both `src/` and `mobile/src/`): `E2eError`, `DecryptError`, `ReplayError`, `b64uEncode`/`b64uDecode`, `generateEcdhKeyPair`, `deriveDeviceKey`, `importAesKey`, `sasCode`, `sealEnvelope`, `openEnvelope`, `sealStreamFrame`, `openStreamFrame`, `ReplayGuard`. |
| `src/core/secrets.ts` *(modified)* | 1 | Add `"mobile.device_key"` (`scoped: true`, `where: "/mobile pair"`, base64url 32-byte key check) to `KNOWN`. |
| `src/core/mobile.ts` *(new)* | 3 | `MobileDevices` (DI: `{ file, secrets, now?, randomBytes? }`): manages `<home>/mobile.json` (`public_url`, `devices[]`), 300-second single-use `PairingTicket` lifecycle (with max 5 failed attempts lockout), `startPairing(mobileOrigin, host)`, `finishPairing(req, host)` -> derives & saves `mobile.device_key:<id>`, `verifyAndOpen(env)` with per-device `ReplayGuard`, `revoke(id)` (deletes secret + aborts registered streams), `rename(id, name)`, `setPublicUrl(url)`, `flushReplayFloors()`, `status()`. |
| `src/ui/http.ts` *(modified)* | 16 (`ui`) | Tighten `RemoteGate`: only the 3 remote paths (`/^\/api\/mobile\/(?:pair\/finish|rpc|stream)$/`) are eligible for remote CORS when `policy().on` is true; all other paths ALWAYS run through `LocalOnly` (`OwnHostOnly` + `SameOrigin` + reject `X-Forwarded-For` / `X-Forwarded-Host`). Add `dispatchLocal(routes, req)` returning `{ status, contentType, body: Buffer }` for in-process RPC dispatch, plus `via?: "web" | "app"` support on synthetic requests. |
| `src/ui/routes/mobile.ts` *(new)* | 16 (`ui`) | Local-only admin routes (`GET /api/mobile`, `POST /api/mobile` command area, `POST /api/mobile/pair/start`, `DELETE /api/mobile/devices/:id`) and the 3 remote E2E endpoints (`POST /api/mobile/pair/finish`, `POST /api/mobile/rpc` with `MOBILE_ALLOWLIST`, `POST /api/mobile/stream` with active-stream registry per `device_id`). |
| `src/ui/commands/mobile.ts`, `part.ts`, `table.ts`, `index.ts` *(new/modified)* | 16 (`ui`) | `/mobile` command (`/mobile`, `/mobile url <url>`, `/mobile pair [origin]`, `/mobile revoke <id>`, `/mobile rename <id> <name>`), registered in `COMMANDS` and `ADMIN`; extend `Via` with `"mobile"` and enforce `MOBILE_COMMANDS` allowlist in `Commands.run()`. |
| `src/ui/server.ts`, `projects.ts`, `cli.ts` *(modified)* | 16 (`ui`) | Construct `MobileDevices` in `personalParts` (`<home>/mobile.json` + shared `Secrets`), mount `mobileRoutes` on personal installs, flush replay floors + abort active mobile streams in `App.stop()`. |
| `ui/src/components/MobileCard.tsx` *(modified)* | Desktop UI | Upgrade into full pairing & device management card: Public HTTPS URL of this PC (e.g. `https://work-pc.tailnet.ts.net`), Mobile web origin (`https://mobile.example.com`), On/Off toggle, **Pair new phone** button displaying the live SVG QR code + 5-minute countdown + Copy pairing link + latest SAS verify code, and the **Paired devices** list (name, SAS fingerprint, last seen, **Revoke** with confirm). |
| `mobile/src/keystore.ts` *(new)* | Mobile PWA | `KeyVault` over IndexedDB (`luxebots-mobile-keys`, object store `devices`): stores `{ device_id, key: CryptoKey (extractable: false), next_seq: number }`, plus `MemoryKeyVault` fake beside it for offline `node:test` testing. |
| `mobile/src/transport.ts` *(modified)* | Mobile PWA | Add `E2eTransport implements MachineTransport` (uses `src/std/e2e.ts` + `KeyVault`, encrypts RPCs over `POST /api/mobile/rpc`, decodes `body_b64` into `Blob` for `blob()`, encrypts/verifies monotonic `stream_seq` over `POST /api/mobile/stream`, surfaces `401` revoked errors clearly). Export `completePairing(payload, deviceName, vault, fetchFn?)` for `PairScreen`. |
| `mobile/src/machines.ts` *(modified)* | Mobile PWA | Extend `Machine` with `device_id: string | null` and `sas: string | null` (migrating Phase 1 saved entries cleanly to `device_id: null, sas: null`). |
| `mobile/src/components/PairScreen.tsx` *(new)* & `FleetHub.tsx` / `MachineModal.tsx` / `App.tsx` *(modified)* | Mobile PWA | Handle `#pair=<payload>` automatically on launch (immediately clearing `location.hash` via `history.replaceState`!), show machine name + HTTPS URL + 1-tap **Pair this phone** (or auto-complete with confirm), show the **6-char SAS code** to compare against the PC screen, provide **Paste pairing link** fallback inside `MachineModal`, and show **"Pair required"** + 1-tap Pair button on unpaired Phase 1 machines in `FleetHub`. |

*(Layer verification: `src/std/qr.ts` -> Layer 0; `src/std/e2e.ts` -> Layer 1; `src/core/mobile.ts` -> Layer 3. All three will be added to `LAYERS` in `tests/layers.test.ts`, `CLAUDE.md`, and `docs/architecture/core.md`.)*

---

## 6. User Flows (Low-Typing Mobile & Desktop UX)

### Desktop (`.exe` App — `Settings › Connections › Mobile access`)
1. Enter this PC's HTTPS address (e.g. `https://work-pc.tailnet.ts.net` from Tailscale Serve) and your deployed mobile PWA origin (e.g. `https://mobile.example.com`), then turn **Mobile access** on.
2. Click **Pair new phone** → a crisp SVG QR code appears with a **5:00** countdown timer and a **Copy pairing link** button.
3. Once the phone scans and completes the handshake, the card refreshes automatically to show the newly paired phone with its 6-character verification code (e.g. `K7M-4PX`), last-seen timestamp, and a **Revoke** button.

### Phone (Deployed HTTPS Mobile PWA)
1. Point the phone's built-in Camera app at the QR code on the PC screen and tap the link banner.
2. The PWA opens, immediately strips `#pair=...` from the address bar, prompts for a short device label (pre-filled e.g. `"iPhone"` / `"Android"` — zero typing required), and completes the ECDH handshake on 1 tap.
3. Phone shows **"Paired with work-pc"** and the 6-character SAS code (`K7M-4PX`) to visually match against the PC screen, then jumps straight into `FleetHub`.
4. If the phone is later revoked on the PC, `FleetHub` marks that machine `"Device revoked — pair again"` with a 1-tap re-pair action (clearing the stale key from IndexedDB).

---

## 7. Testing & Verification Strategy

Every test runs offline via `node:test` with zero network access:

- **`tests/qr.test.ts`:** Table-driven tests for `qrMatrix` / `qrSvg` across short ASCII, long `#pair=` URLs (~220 bytes), UTF-8 characters, finder-pattern & quiet-zone geometry, valid self-contained SVG output, and oversize input error handling.
- **`tests/e2e.test.ts`:** Full round-trip Web Crypto tests on `src/std/e2e.ts`: ECDH P-256 key derivation symmetry (both sides derive identical key & identical 6-char SAS), AES-256-GCM seal/open for RPC and stream frames, AAD tampering rejection (`DecryptError`), wrong key rejection, `ReplayGuard` sliding window (in-order, out-of-order within 128, duplicate rejection, below-window rejection, restart floor), and clock-skew rejection (`±5 min`).
- **`tests/mobile_devices.test.ts`:** `MobileDevices` lifecycle: `startPairing` -> 300s TTL expiration -> single-use consumption -> wrong token rate limit (5 attempts cancels ticket) -> key stored in `Secrets` (never in `mobile.json` or `status()`) -> `revoke` removes secret & aborts active stream controllers -> persistence across restart (`replay_floor` preserved).
- **`tests/mobile_e2e_routes.test.ts`:** End-to-end HTTP server scenarios:
  1. Strict lockdown: even with remote access ON, original `/api/status`, `/api/projects`, `/api/secrets`, `/api/lobby`, and `/` reject foreign `Host`, cross-origin, AND proxied (`X-Forwarded-For` / `X-Forwarded-Host`) requests with `403`, while non-proxied loopback desktop requests still succeed `200`.
  2. Full pairing -> encrypted `POST /api/mobile/rpc` (`GET /api/projects`, `POST /api/lobby` with `x-luxebots-repo`, binary `GET /api/features/<id>/shots/<name>` via `body_b64`, slash command `/secret` refused via `via: "app"`).
  3. Allowlist enforcement: encrypted RPC to `/api/secrets`, `/api/account`, `POST /api/settings`, `POST /api/project`, `/api/export` returns encrypted `403`.
  4. Encrypted `POST /api/mobile/stream`: receives encrypted `ChannelMsg` frames with monotonic `seq`, and calling `DELETE /api/mobile/devices/:id` aborts the live stream immediately and rejects subsequent RPCs with `401`.
- **`tests/mobile/e2e_transport.test.ts`:** `E2eTransport` + `MemoryKeyVault` + `completePairing` tested directly against a real in-process `luxebots` server handler (via fake `fetch` adapter — zero real sockets/network!) proving real browser-side `E2eTransport` interoperates byte-for-byte with backend `mobileRoutes`.
- **Full gates:** `tsc --noEmit`, Biome `check`, `tests/layers.test.ts`, `tests/diagrams.test.ts`, `tests/mobile/*.test.ts`, `tests/ui/*.test.ts`, `cd ui && npm run build`, `cd mobile && npm run build`.

---

## 8. What Is Left to the Builder

The builder is free to settle these details without re-asking the owner:
- Exact QR version auto-selection table and mask-scoring heuristic inside `src/std/qr.ts` (as long as standard ISO 18004 Byte-mode ECC-M QR codes scan cleanly on iOS Camera and Android Camera).
- Exact IndexedDB schema upgrade callback details inside `mobile/src/keystore.ts` (invariant: `extractable: false`, never writes keys to `localStorage`).
- Exact device name auto-guess from `navigator.userAgent` (`"iPhone"`, `"iPad"`, `"Android"`, `"Mobile browser"`) on `PairScreen`.
- Exact CSS spacing/countdown presentation inside `MobileCard.tsx` and `PairScreen.tsx`, following existing `luxebots` tokens and `frontend-design` restraint.
