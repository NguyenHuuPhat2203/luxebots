# Mobile E2E Encryption, QR Pairing & Local-Route Lockdown (Phase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Lock all existing `/api/*` routes back to strict localhost-only access, add zero-typing 5-minute (`300s`) QR pairing with 6-character SAS verification and per-device revocation, and encrypt every mobile RPC, binary QA screenshot, and SSE stream frame end-to-end with ECDH P-256 + HKDF-SHA256 + AES-256-GCM across `src/`, `ui/`, and `mobile/`.

**Architecture:** One pure Web Crypto E2E module (`src/std/e2e.ts`, zero `node:*` imports) is shared verbatim by Node 24 (`src/`) and the browser PWA (`mobile/src/`), alongside a zero-dependency ISO 18004 QR generator (`src/std/qr.ts`) and per-device registry (`src/core/mobile.ts`, storing keys exclusively in `core/secrets.ts`). `RemoteGate` locks every original route to `LocalOnly` (refusing `X-Forwarded-For`/`X-Forwarded-Host` and foreign `Host`) and opens only `/api/mobile/{pair/finish,rpc,stream}`, which dispatch decrypted requests in-process through `MOBILE_ALLOWLIST`, `projects.known("")`, and `via: "mobile"` (`MOBILE_COMMANDS`). On the phone, `E2eTransport` drops behind Phase 1's `MachineTransport` seam using non-extractable IndexedDB `CryptoKey`s.

**Tech Stack:** Node.js >= 24 (`globalThis.crypto.subtle`), TypeScript (`strict`, `erasableSyntaxOnly`, `verbatimModuleSyntax`), React 19, Vite 6, IndexedDB, `node:test`, Biome. Zero new third-party dependencies.

**Spec:** `docs/superpowers/specs/2027-01-01-mobile-e2e-security-design.md`

## Global Constraints

- Node.js >= 24 runs `src/` TypeScript directly; `tsconfig.json` uses `strict`, `erasableSyntaxOnly` (no `enum`, no `namespace`, no parameter properties), `verbatimModuleSyntax` (`import type`), and explicit `.ts` import extensions.
- Zero new third-party npm packages beyond `package.json`, `ui/package.json`, `desktop/package.json`, and `mobile/package.json`.
- Biome (`npm run lint`: 2-space indent, 100 columns, `recommended` rules); every file uses LF line endings (`.gitattributes`).
- Layer rule (`tests/layers.test.ts`): every new `src/` module (`std/qr` Layer 0, `std/e2e` Layer 1, `core/mobile` Layer 3) is registered in `LAYERS`, `CLAUDE.md`, and `docs/architecture/core.md` and imports only from inner layers.
- Naming (`docs/standards.md`): server files `snake_case.ts`, React components `PascalCase.tsx`, pure web modules `lowercase.ts`, classes/types `PascalCase` nouns (no `Manager`, `Helper`, `Util`), wire/disk fields `snake_case`, tests `test_<behaviour_sentence>`.
- Security invariants: PC device keys live exclusively in `core/secrets.ts` (`mobile.device_key:<id>`, mode `0600`) — never in `mobile.json`, logs, errors, or API status; phone `CryptoKey`s live exclusively in IndexedDB with `extractable: false` — never in `localStorage`; pairing secrets travel only in URL `#fragment` (`#pair=...`), never in query strings; never use `dangerouslySetInnerHTML`.
- All code, comments, JSDoc, UI copy, and `docs/` in English; never include "Claude" in product/feature names; no violet, gold human accent, yellow folded slip, Lucide SVGs only, `44px` touch targets, `16px` inputs.
- Offline tests only (`node:test`, zero real network calls); pure `src/std/e2e.ts` and `mobile/src/*.ts` keep Node-compatible types so root `tsc --noEmit` and `node --test` pass cleanly.
- Agents never run `git commit` (`CLAUDE.md`); leave git commits to the human.

## Review Focus

1. **Proxy-header bypass on locked-down local routes (`X-Forwarded-For` / `X-Forwarded-Host` with rewritten `Host: 127.0.0.1:8765`):** When `remote.on === true`, a reverse proxy (Tailscale Serve / Cloudflare Tunnel / Nginx) forwarding to `127.0.0.1:8765` MUST still get `403` on `/`, `/api/status`, `/api/secrets`, `/api/mobile`, etc., while non-proxied Electron `.exe` loopback requests (`127.0.0.1:8765`, no forwarded headers) continue returning `200`. *(Pinned in Task 4 `tests/mobile_e2e_routes.test.ts`.)*
2. **Slash-command & unknown-repo privilege escalation through encrypted `POST /api/mobile/rpc`:** A paired phone sending encrypted `POST /api/lobby` with `/mcp add ...`, `/export md --raw`, `/settings approval yolo`, `/secret`, `/trust on`, or `/mobile`, OR passing an unknown `repo` not in `projects.known("")` (e.g. `~` or `<home>`), MUST be refused cleanly while allowed mobile commands on known projects succeed. *(Pinned in Task 4 `tests/mobile_e2e_routes.test.ts`.)*
3. **QR SVG payload capacity & standard geometry for 5-minute `#pair=` URLs:** A ~240-byte `#pair=` URL (long Tailscale hostname + 65B raw P-256 public key + 32B token) must encode cleanly into a valid ISO 18004 Byte-mode ECC-M QR matrix (auto-selecting Versions 1–12 with proper finder patterns, alignment patterns, Reed-Solomon ECC, format/version info, and 4-module quiet zone). *(Pinned in Task 1 `tests/qr.test.ts`.)*
4. **Concurrent RPCs, restart replay persistence, and instant SSE kill on device revocation:** Out-of-order parallel RPCs within the 128-slot `ReplayGuard` window must succeed; duplicate `seq`, stale `seq` after restart (`replay_floor`), and envelopes outside `±300_000ms` clock skew must return `409`; revoking a device must immediately abort its open SSE stream and reject its next RPC with `401`. *(Pinned in Task 2 `tests/e2e.test.ts`, Task 3 `tests/mobile_devices.test.ts`, Task 4 `tests/mobile_e2e_routes.test.ts`.)*
5. **Non-extractable `CryptoKey`, immediate `#pair=` hash scrub, and Phase 1 upgrade UX:** Opening `#pair=...` must strip `location.hash` immediately via `history.replaceState` before network I/O; derived phone keys must have `extractable === false`; unpaired Phase 1 machines in `localStorage` must show `"Pair required"` and never attempt unencrypted remote calls. *(Pinned in Task 6 `tests/mobile/e2e_transport.test.ts` and Task 7.)*

---

### Task 1: Pure QR Code Matrix & SVG Encoder (`src/std/qr.ts`) + Phase 2 Wire Types (`src/core/wire.ts`)

**Files:**
- Create: `src/std/qr.ts`
- Modify: `src/core/wire.ts`
- Modify: `tests/layers.test.ts` (register `"std/qr"` in Layer 0)
- Create: `tests/qr.test.ts`

**Interfaces:**
- Consumes: nothing (`src/std/qr.ts` and `src/core/wire.ts` both sit at Layer 0 with zero imports).
- Produces:
  - `src/std/qr.ts`:
    - `export class QrError extends Error {}`
    - `export interface QrMatrix { readonly version: number; readonly size: number; readonly modules: readonly (readonly boolean[])[]; }`
    - `export function qrMatrix(text: string): QrMatrix` (ISO 18004 Byte mode, ECC Level M, Versions 1–12 up to 287 UTF-8 bytes)
    - `export function qrSvg(text: string): string` (self-contained SVG with 4-module quiet zone, `#ffffff` background and `#000000` modules, zero scripts/external refs)
  - `src/core/wire.ts`:
    - `MobileDeviceView` (`id`, `name`, `sas`, `created_at`, `last_seen_at`)
    - `MobileStatus` (`public_url: string | null`, `devices: MobileDeviceView[]`, `pairing_active: boolean`, `pairing_expires_at: number | null`)
    - `PairingPayload` (`v: 1`, `url: string`, `name: string`, `token: string`, `pub: string`)
    - `PairingStartBody` (`ticket_id: string`, `expires_at: number`, `qr_svg: string`, `pair_url: string`)
    - `PairingFinishBody` (`v: 1`, `token: string`, `pub: string`, `device_name: string`)
    - `PairingFinishReply` (`v: 1`, `device_id: string`, `host: string`, `sas: string`, `confirm: E2eEnvelope`)
    - `E2eEnvelope` (`v: 1`, `device_id: string`, `seq: number`, `ts: number`, `nonce: string`, `ct: string`)
    - `E2eRpcRequest` (`method: "GET" | "POST" | "DELETE"`, `path: string`, `repo?: string`, `body?: unknown`)
    - `E2eRpcResponse` (`status: number`, `content_type: string`, `body?: unknown`, `body_b64?: string`, `text?: string`)
    - `E2eStreamOpen` (`repo: string`, `stream_id: string`)
    - `E2eStreamFrame` (`v: 1`, `seq: number`, `nonce: string`, `ct: string`)

- [ ] **Step 1: Write failing tests in `tests/qr.test.ts`**

Create `tests/qr.test.ts` *(pins Review Focus #3)*:
- `test_qrMatrix_encodes_short_utf8_and_full_pair_urls_with_valid_finder_and_timing_patterns`: table-driven test over `"hello"`, `"https://mobile.example.com/#pair=" + "A".repeat(210)` (~243 bytes, Version 10–12), Vietnamese UTF-8 `"Đăng nhập"`, empty string (throws `QrError`), and 400-byte oversize input (throws `QrError`). Asserts exact `size === version * 4 + 17`, all three 7×7 finder patterns at `(0,0)`, `(0,size-7)`, `(size-7,0)` with white separators, alternating timing lines on row 6 / col 6, and dark module at `(size - 8, 8)`.
- `test_qrSvg_produces_valid_self_contained_svg_with_quiet_zone`: verifies `<svg` root, `viewBox="0 0 <size+8> <size+8>"`, white background rect, dark `<path`, zero `<script` tags, and deterministic output.

- [ ] **Step 2: Run test to verify it fails**

Run: `/home/votie/.local/bin/node --test --import ./tests/support/setup.ts tests/qr.test.ts`
Expected: FAIL (`src/std/qr.ts` does not exist).

- [ ] **Step 3: Implement `src/std/qr.ts`, add Phase 2 wire types to `src/core/wire.ts`, and update `tests/layers.test.ts`**

- Implement ISO 18004 Byte-mode ECC-M QR encoder for Versions 1–12 in `src/std/qr.ts`: GF(256) polynomial `0x11d` Reed-Solomon generator/remainder, block interleaving table for Versions 1–12 ECC-M, finder/separator/alignment/timing/dark-module/format-info (BCH(15,5) masked `0x5412`) and Version >= 7 version-info (BCH(18,6)), all 8 mask patterns evaluated with standard penalty rules (or minimum penalty selector), and `qrSvg` combining dark modules into one compact `<path d="..."/>`.
- Add all Phase 2 wire interfaces to `src/core/wire.ts`.
- Add `"std/qr"` to `LAYERS[0]` in `tests/layers.test.ts`.

- [ ] **Step 4: Run tests, typecheck & lint**

Run: `/home/votie/.local/bin/node --test --import ./tests/support/setup.ts tests/qr.test.ts tests/layers.test.ts && ./node_modules/@typescript/typescript-win32-x64/lib/tsc.exe --noEmit -p . < /dev/null && ./node_modules/@biomejs/cli-win32-x64/biome.exe check < /dev/null`
Expected: PASS (0 errors).

---

### Task 2: Shared Pure Web Crypto E2E Module (`src/std/e2e.ts`) & `core/secrets.ts` Registration

**Files:**
- Create: `src/std/e2e.ts`
- Modify: `src/core/secrets.ts` (add scoped `"mobile.device_key"` to `KNOWN`)
- Modify: `tests/layers.test.ts` (register `"std/e2e"` in Layer 1)
- Create: `tests/e2e.test.ts`

**Interfaces:**
- Consumes: `E2eEnvelope`, `E2eStreamFrame` (`src/core/wire.ts`), `globalThis.crypto.subtle` / `globalThis.crypto.getRandomValues` (zero `node:*` imports so `mobile/` imports `src/std/e2e.ts` directly!).
- Produces (`src/std/e2e.ts`):
  - `export const E2E_VERSION = 1 as const;`
  - `export const CLOCK_SKEW_MS = 300_000;`
  - `export const REPLAY_WINDOW = 128;`
  - `export class E2eError extends Error {}`
  - `export class DecryptError extends E2eError {}`
  - `export class ReplayError extends E2eError {}`
  - `export type EnvelopeDir = "c2s:rpc" | "s2c:rpc" | "c2s:stream" | "s2c:confirm";`
  - `export function b64uEncode(bytes: Uint8Array): string`
  - `export function b64uDecode(text: string): Uint8Array`
  - `export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean`
  - `export function generateEcdhKeyPair(): Promise<{ privateKey: CryptoKey; publicRaw: Uint8Array }>`
  - `export function deriveDeviceKeyBytes(privateKey: CryptoKey, peerPublicRaw: Uint8Array, token: Uint8Array, deviceId: string): Promise<Uint8Array>`
  - `export function importAesKey(raw: Uint8Array, extractable?: boolean): Promise<CryptoKey>` (default `extractable = false`)
  - `export function sasCode(tokenB64: string, pcPubB64: string, phonePubB64: string, deviceId: string): Promise<string>` (format `XXX-XXX`, Crockford-32 alphabet without `0/O/1/I`)
  - `export function sealEnvelope(key: CryptoKey, meta: { device_id: string; dir: EnvelopeDir; seq: number; ts: number }, payload: unknown): Promise<E2eEnvelope>`
  - `export function openEnvelope<T>(key: CryptoKey, dir: EnvelopeDir, env: E2eEnvelope): Promise<T>` (throws `DecryptError` on version/format/tag/AAD mismatch)
  - `export function sealStreamFrame(key: CryptoKey, meta: { device_id: string; stream_id: string; seq: number }, payload: unknown): Promise<E2eStreamFrame>`
  - `export function openStreamFrame<T>(key: CryptoKey, meta: { device_id: string; stream_id: string; expected_seq: number }, frame: E2eStreamFrame): Promise<T>` (throws `ReplayError` on `seq !== expected_seq`, `DecryptError` on tag/AAD mismatch)
  - `export class ReplayGuard` (`constructor(floor?: number)`, `check(seq: number, ts: number, nowMs: number): void`, `highest(): number`)

- [ ] **Step 1: Write failing tests in `tests/e2e.test.ts`**

Create `tests/e2e.test.ts` *(pins Review Focus #4)*:
- `test_ecdh_p256_hkdf_and_sas_match_across_both_sides_and_reject_mitm_key`: generates PC & phone keypairs, derives identical 32-byte key + identical `XXX-XXX` SAS code on both sides, verifies `importAesKey(raw, false).extractable === false`, and verifies substituting an attacker's public key changes both derived key and SAS.
- `test_sealEnvelope_and_openEnvelope_bind_aad_and_reject_tampering`: round-trips JSON with Vietnamese text (`"Đăng nhập"`), verifies tampering `seq`, `ts`, `device_id`, `dir`, `nonce`, or `ct` throws `DecryptError`.
- `test_sealStreamFrame_enforces_strict_monotonic_seq_and_stream_id_binding`: verifies seq `1, 2, 3` decrypt cleanly, replaying `seq: 2` or skipping to `seq: 4` throws `ReplayError`, and wrong `stream_id` throws `DecryptError`.
- `test_ReplayGuard_supports_128_slot_out_of_order_window_restart_floor_and_clock_skew`: verifies concurrent seqs `5, 2, 4, 1, 3` all pass, duplicate `3` throws `ReplayError`, `seq <= highest - 128` throws `ReplayError`, persisted `new ReplayGuard(50)` rejects `seq <= 50` and accepts `51`, and `|now - ts| > 300_000` throws `ReplayError`.

- [ ] **Step 2: Run test to verify it fails**

Run: `/home/votie/.local/bin/node --test --import ./tests/support/setup.ts tests/e2e.test.ts`
Expected: FAIL (`src/std/e2e.ts` does not exist).

- [ ] **Step 3: Implement `src/std/e2e.ts`, update `src/core/secrets.ts` & `tests/layers.test.ts`**

- Implement `src/std/e2e.ts` strictly using Web Crypto (`globalThis.crypto.subtle`, `globalThis.crypto.getRandomValues`), `TextEncoder`/`TextDecoder`, and pure base64url (no `Buffer` dependency so browsers run it unchanged without polyfills!).
- In `src/core/secrets.ts`: add `"mobile.device_key": { label: "Mobile device E2E key", where: "/mobile pair", scoped: true, check: base64url32 }` to `KNOWN` (validating decodes to exactly 32 bytes).
- Add `"std/e2e"` to `LAYERS[1]` in `tests/layers.test.ts`.

- [ ] **Step 4: Run tests, typecheck & lint**

Run: `/home/votie/.local/bin/node --test --import ./tests/support/setup.ts tests/e2e.test.ts tests/secrets.test.ts tests/layers.test.ts && ./node_modules/@typescript/typescript-win32-x64/lib/tsc.exe --noEmit -p . < /dev/null && ./node_modules/@biomejs/cli-win32-x64/biome.exe check < /dev/null`
Expected: PASS.

---

### Task 3: `MobileDevices` Registry, 300s `PairingTicket` & Stream Revocation (`src/core/mobile.ts`)

**Files:**
- Create: `src/core/mobile.ts`
- Modify: `tests/layers.test.ts` (register `"core/mobile"` in Layer 3)
- Create: `tests/mobile_devices.test.ts`

**Interfaces:**
- Consumes: `readJson`, `writeJson` (`src/std/compat.ts`), `qrSvg` (`src/std/qr.ts`), `E2eError`, `DecryptError`, `ReplayError`, `ReplayGuard`, `b64uEncode`, `b64uDecode`, `constantTimeEqual`, `generateEcdhKeyPair`, `deriveDeviceKeyBytes`, `importAesKey`, `sasCode`, `sealEnvelope`, `openEnvelope`, `sealStreamFrame` (`src/std/e2e.ts`), `Secrets` (`src/core/secrets.ts`), `MobileDeviceView`, `MobileStatus`, `PairingStartBody`, `PairingFinishBody`, `PairingFinishReply`, `E2eEnvelope`, `E2eStreamFrame` (`src/core/wire.ts`).
- Produces (`src/core/mobile.ts`):
  - `export const PAIRING_TTL_S = 300;` (5 minutes)
  - `export const MAX_PAIR_ATTEMPTS = 5;`
  - `export class MobileAuthError extends Error {}` (maps to HTTP `401`)
  - `export class MobilePairError extends Error {}` (maps to HTTP `400`/`409`)
  - `export function validPublicUrl(raw: string): string | null` (`https://...` anywhere, or `http://localhost|127.0.0.1|[::1][:port]` for local dev, stripped of trailing `/`)
  - `export class MobileDevices` (DI: `{ file: string; secrets: Secrets; now?: () => number; randomBytes?: (n: number) => Uint8Array }`):
    - `publicUrl(): string | null`
    - `setPublicUrl(raw: string | null): string | null`
    - `status(): MobileStatus` (NEVER contains keys or active token)
    - `startPairing(mobileOrigin: string, host: string): Promise<PairingStartBody>` (creates 300s single-use ticket + `qrSvg(pair_url)`)
    - `finishPairing(req: PairingFinishBody, host: string): Promise<PairingFinishReply>` (constant-time token check, max 5 attempts cancels ticket, saves `mobile.device_key:<id>` in `Secrets`, persists metadata in `mobile.json`, returns encrypted `confirm` + `sas`)
    - `openDeviceEnvelope<T>(dir: "c2s:rpc" | "c2s:stream", env: E2eEnvelope): Promise<{ deviceId: string; key: CryptoKey; seq: number; payload: T }>` (loads key from `Secrets` on demand, checks `ReplayGuard`, updates `last_seen_at`, periodically flushes `replay_floor` every 64 seqs)
    - `sealDeviceRpc(deviceId: string, key: CryptoKey, seq: number, payload: unknown): Promise<E2eEnvelope>`
    - `sealDeviceStream(deviceId: string, key: CryptoKey, streamId: string, seq: number, payload: unknown): Promise<E2eStreamFrame>`
    - `registerStream(deviceId: string, controller: AbortController): () => void`
    - `revoke(deviceId: string): boolean` (aborts all active streams for `deviceId`, drops `mobile.device_key:<deviceId>` from `Secrets`, removes device from `mobile.json`)
    - `rename(deviceId: string, name: string): boolean`
    - `flushReplayFloors(): void`
    - `closeAllStreams(): void`

- [ ] **Step 1: Write failing tests in `tests/mobile_devices.test.ts`**

Create `tests/mobile_devices.test.ts` *(pins Review Focus #4)*:
- `test_validPublicUrl_allows_https_and_loopback_only`: table-driven over `https://pc.tailnet.ts.net/`, `http://localhost:8765`, `http://127.0.0.1:8765`, `http://192.168.1.10:8765` (`null`), `ftp://x` (`null`).
- `test_MobileDevices_pairing_lifecycle_300s_ttl_single_use_and_rate_limit`:
  - Uses injectable fake clock `nowMs`.
  - Verifies `startPairing` fails if `publicUrl()` is unset, succeeds once set, returns `expires_at === now + 300_000`, valid SVG `qr_svg`, and `pair_url` starting with `${mobileOrigin}/#pair=`.
  - Verifies ticket expires after `300_001ms` (`MobilePairError`).
  - Verifies 5 wrong tokens cancel the active ticket immediately so even the real token fails on attempt 6.
  - Verifies a valid `finishPairing` consumes the ticket (second attempt with same token fails), writes `mobile.device_key:<id>` to `Secrets` (and NOT to `mobile.json` or `status()`), and `confirm` decrypts with the phone-derived key with matching 6-char `sas`.
- `test_MobileDevices_revoke_aborts_streams_and_persists_replay_floor_across_restart`:
  - Opens envelopes `seq = 1, 2`, registers 2 active stream `AbortController`s for `deviceId`, calls `flushReplayFloors()`, constructs a fresh `MobileDevices` instance on the same `file` + `secrets` (simulating PC restart), asserts `seq = 2` is rejected with `ReplayError` and `seq = 3` succeeds.
  - Calls `revoke(deviceId)` -> asserts both `AbortController`s are aborted immediately, secret key is dropped from `Secrets`, and subsequent `openDeviceEnvelope` throws `MobileAuthError`.

- [ ] **Step 2: Run test to verify it fails**

Run: `/home/votie/.local/bin/node --test --import ./tests/support/setup.ts tests/mobile_devices.test.ts`
Expected: FAIL (`src/core/mobile.ts` does not exist).

- [ ] **Step 3: Implement `src/core/mobile.ts` and register `"core/mobile"` in `tests/layers.test.ts` (`LAYERS[3]`)**

- Ensure `MobileDevices` never keeps raw secret key bytes in long-lived fields (reads `secrets.get("mobile.device_key:" + id)` at point of use and imports a non-extractable `CryptoKey` per request or evicts on revoke — reading from `Secrets`'s mtime-cached store and importing `CryptoKey` takes <0.05ms and guarantees `luxebots secret drop` takes effect immediately!).
- Write `mobile.json` atomically via `writeJson` with mode `0o600`.

- [ ] **Step 4: Run tests, typecheck & lint**

Run: `/home/votie/.local/bin/node --test --import ./tests/support/setup.ts tests/mobile_devices.test.ts tests/layers.test.ts && ./node_modules/@typescript/typescript-win32-x64/lib/tsc.exe --noEmit -p . < /dev/null && ./node_modules/@biomejs/cli-win32-x64/biome.exe check < /dev/null`
Expected: PASS.

---

### Task 4: Strict `RemoteGate` Lockdown, `dispatchLocal`, `mobileRoutes` & `MOBILE_COMMANDS` (`src/ui/`)

**Files:**
- Modify: `src/ui/http.ts` (`LocalOnly` rejecting `X-Forwarded-For`/`X-Forwarded-Host`, tightened `RemoteGate` allowing remote CORS ONLY on `/api/mobile/{pair/finish,rpc,stream}`, `dispatchLocal` in-process synthetic dispatch)
- Modify: `src/ui/commands/part.ts` (`Via = "web" | "editor" | "app" | "mobile"`)
- Modify: `src/ui/commands/table.ts` (`MOBILE_COMMANDS` allowlist, `/mobile` row in `COMMANDS` & `ADMIN` & `appBarred`)
- Modify: `src/ui/commands/index.ts` (enforce `MOBILE_COMMANDS` when `call.via === "mobile"`)
- Create: `src/ui/commands/mobile.ts` (`/mobile`, `/mobile url`, `/mobile pair`, `/mobile revoke`, `/mobile rename`)
- Create: `src/ui/routes/mobile.ts` (local admin routes + 3 remote E2E endpoints with `MOBILE_ALLOWLIST` and `projects.known("")` check)
- Modify: `src/ui/routes/chat.ts` (propagate synthetic `via: "mobile"` header/flag from `dispatchLocal` into `p.commands.run`)
- Modify: `src/ui/project.ts`, `src/ui/projects.ts`, `src/ui/server.ts`, `src/cli.ts` (wire `MobileDevices`, flush replay floors & abort streams on `App.stop()`)
- Modify: `tests/mobile_remote.test.ts` (update Phase 1 assertions for strict local-route lockdown)
- Create: `tests/mobile_e2e_routes.test.ts`

**Interfaces:**
- Consumes: `MobileDevices`, `validPublicUrl`, `MobileAuthError`, `MobilePairError` (`src/core/mobile.ts`), `DecryptError`, `ReplayError` (`src/std/e2e.ts`), `folderRefusal` (`src/ui/projects.ts`), `sse`, `sendJson` (`src/ui/http.ts`).
- Produces:
  - Local-only admin routes (refused if proxied or foreign `Host`):
    - `GET /api/mobile` -> `MobileStatus`
    - `POST /api/mobile` `{ command: "/mobile ..." }` -> `AreaReply<MobileStatus>`
    - `POST /api/mobile/pair/start` `{ mobile_origin?: string }` -> `PairingStartBody` (requires `remote.on`, `public_url`, concrete non-`*` origin)
    - `DELETE /api/mobile/devices/:id` -> `{ ok: true, status: MobileStatus }`
  - Remote E2E routes (the ONLY 3 paths `RemoteGate` exposes remotely):
    - `POST /api/mobile/pair/finish` -> `PairingFinishReply`
    - `POST /api/mobile/rpc` -> encrypted `E2eEnvelope` wrapping `E2eRpcResponse`
    - `POST /api/mobile/stream` -> SSE of `E2eStreamFrame` (`data: ...\r\n\r\n`)
  - `MOBILE_COMMANDS` allowlist enforced on `via === "mobile"`.

- [ ] **Step 1: Write failing security & E2E route tests in `tests/mobile_e2e_routes.test.ts`**

Create `tests/mobile_e2e_routes.test.ts` *(pins Review Focus #1, #2, #4)*:
1. `test_strict_local_lockdown_blocks_proxied_and_remote_access_to_all_original_routes`:
   - Enable `/settings remote on https://mobile.example.com`.
   - Assert requests to `/`, `/api/status`, `/api/projects`, `/api/secrets`, `/api/lobby`, `/api/mobile`, `/api/mobile/pair/start` with `X-Forwarded-For: 100.64.0.5` or `X-Forwarded-Host: pc.tailnet.ts.net` (EVEN with `Host: 127.0.0.1:<port>`!) return `403`, and foreign `Host` returns `403`.
   - Assert non-proxied Electron desktop loopback requests (`Host: 127.0.0.1:<port>`, `Origin: http://127.0.0.1:<port>`, no forwarded headers) succeed `200`.
   - Assert `OPTIONS` preflight returns `204` ONLY on `/api/mobile/pair/finish`, `/api/mobile/rpc`, `/api/mobile/stream` for `https://mobile.example.com`, and `403` for `https://evil.example.com` or on `/api/projects`.
2. `test_full_e2e_pairing_rpc_allowlist_known_repo_and_mobile_slash_commands`:
   - Configure `/mobile url https://pc.tailnet.ts.net`, call `POST /api/mobile/pair/start`, parse `#pair=` payload, run real client ECDH + `POST /api/mobile/pair/finish`, verify `confirm` & `sas`.
   - Call encrypted `POST /api/mobile/rpc` for `GET /api/projects`, `GET /api/status`, `POST /api/lobby` on known `repoB` (verifying `projects.current("")` stays on `repoA`), binary `GET /api/features/<id>/shots/<name>` (verifying `body_b64` round-trips exact PNG bytes!), and `GET /api/settings`.
   - **Allowlist check:** encrypted RPC to `GET /api/secrets`, `POST /api/settings`, `POST /api/project`, `GET /api/export`, `GET /api/account`, `GET /api/mcp` returns encrypted `403`.
   - **Known-project check (Review Focus #2):** encrypted RPC with `repo: tmpDir()` (existing dir NOT in `projects.known("")`) returns encrypted `403` and does NOT create a project.
   - **Mobile slash-command allowlist check (Review Focus #2):** encrypted `POST /api/lobby` with `/mcp add evil echo hi`, `/settings approval yolo`, `/export md --raw`, `/secret list`, `/trust on`, `/mobile` are all refused (do not mutate state), while `/help` and `/new` succeed!
3. `test_encrypted_stream_delivers_channel_msgs_and_revoke_kills_stream_immediately`:
   - Open encrypted `POST /api/mobile/stream` for known `repoA`; verify `repo` outside `projects.known("")` gets `403`.
   - Push a `ChannelMsg` (with Vietnamese text) to `repoA.channels`; assert client receives and decrypts `E2eStreamFrame` with `seq === 1` and exact text.
   - Call local `DELETE /api/mobile/devices/:id`; assert the live SSE response closes immediately and the next RPC from that device returns `401`.

- [ ] **Step 2: Run test to verify it fails**

Run: `/home/votie/.local/bin/node --test --import ./tests/support/setup.ts tests/mobile_e2e_routes.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `RemoteGate` lockdown, `dispatchLocal`, `MOBILE_COMMANDS`, `mobile` commands & routes, and update `tests/mobile_remote.test.ts`**

- In `src/ui/http.ts`:
  - `LocalOnly(next)`: rejects if `req.headers["x-forwarded-for"] !== undefined || req.headers["x-forwarded-host"] !== undefined` with `403 { error: "this route is local only" }`, then runs `OwnHostOnly(SameOrigin(next))`.
  - `RemoteGate(policy, next)`: checks `REMOTE_MOBILE_PATH = /^\/api\/mobile\/(?:pair\/finish|rpc|stream)$/`. Any request whose URL path does NOT match `REMOTE_MOBILE_PATH` goes straight to `LocalOnly(next)` (always, even when `remote.on === true`!). For matching `REMOTE_MOBILE_PATH` requests, enforces `policy().on` (fail closed on error), explicit `Origin` allowlist (`*` or exact match, or loopback same-origin), sets CORS headers (`content-type`), returns `204` on `OPTIONS`, else delegates to `next`.
  - `dispatchLocal(routes, { method, url, repo, body, via })`: constructs a minimal `Req` (synthetic readable stream for JSON body, `x-luxebots-repo` if `repo`, internal `req.via` field `"mobile"` so `routes/chat.ts` uses `req.via ?? "web"`) + `MemoryResponse` capturing status, `content-type`, and `Buffer` body.
- In `src/ui/routes/mobile.ts`:
  - Enforce `MOBILE_ALLOWLIST` (exact table from Spec Section 4.6) and `isKnownRepo(projects, repo)` (`folderRefusal(repo) === null && projects.known("").includes(resolveReal(repo))`) on both `/api/mobile/rpc` and `/api/mobile/stream`.
  - On `POST /api/mobile/pair/start`, require `remotePolicy().on`, valid `publicUrl()`, and concrete non-`*` `mobileOrigin` (from request body or first non-`*` origin in `remotePolicy().origins`).
- Update `tests/mobile_remote.test.ts` so Phase 1 tests reflect Phase 2's strict lockdown (verifying `RemoteGate` allows CORS on `/api/mobile/*` while locking `/api/projects` & `/api/lobby` to `LocalOnly`!).

- [ ] **Step 4: Run tests, typecheck & lint**

Run: `/home/votie/.local/bin/node --test --import ./tests/support/setup.ts tests/mobile_e2e_routes.test.ts tests/mobile_remote.test.ts tests/http.test.ts tests/server_routes.test.ts tests/settings_api.test.ts tests/layers.test.ts && ./node_modules/@typescript/typescript-win32-x64/lib/tsc.exe --noEmit -p . < /dev/null && ./node_modules/@biomejs/cli-win32-x64/biome.exe check < /dev/null`
Expected: PASS.

---

### Task 5: Desktop `MobileCard.tsx` Upgrade (QR SVG, 5-Min Countdown, SAS & Device Revocation)

**Files:**
- Modify: `ui/src/lines.ts`
- Modify: `ui/src/components/MobileCard.tsx`
- Modify: `tests/ui/lines.test.ts`

**Interfaces:**
- Consumes: `MobileStatus`, `PairingStartBody`, `SettingsStatus` (`src/core/wire.ts`), `GET /api/mobile`, `POST /api/mobile`, `POST /api/mobile/pair/start`, `DELETE /api/mobile/devices/:id`, `GET/POST /api/settings`, `call` / `post` (`ui/src/api.ts`).
- Produces:
  - `ui/src/lines.ts`: `mobileUrlLine(url: string): string`, `mobileRevokeLine(id: string): string`, `mobileRenameLine(id: string, name: string): string`.
  - Upgraded `ui/src/components/MobileCard.tsx` (personal install only, zero `dangerouslySetInnerHTML` — render `qr_svg` safely as `<img src={"data:image/svg+xml;charset=utf-8," + encodeURIComponent(qr_svg)} alt="QR code to pair your phone" />`!).

- [ ] **Step 1: Write failing tests in `tests/ui/lines.test.ts`**

Add `test_mobile_command_lines_format_url_revoke_and_rename`: verifies `mobileUrlLine(" https://pc.tailnet.ts.net ")` -> `"/mobile url https://pc.tailnet.ts.net"`, empty -> `""`, `mobileRevokeLine("ab12")` -> `"/mobile revoke ab12"`, `mobileRenameLine("ab12", " My Phone ")` -> `"/mobile rename ab12 My Phone"`.

- [ ] **Step 2: Run test to verify it fails**

Run: `/home/votie/.local/bin/node --test --import ./tests/support/setup.ts tests/ui/lines.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `lines.ts` helpers and upgrade `ui/src/components/MobileCard.tsx`**

- `MobileCard.tsx`:
  - Loads both `/api/settings` (`remote.on`, `remote.origins`) and `/api/mobile` (`public_url`, `devices`, `pairing_active`, `pairing_expires_at`).
  - Summary shows `on · N devices` or `off`.
  - Form 1: **This computer's HTTPS URL** (`public_url`, saves via `POST /api/mobile` `/mobile url <url>`) + **Allowed mobile web origin** (`remote.origins`, Turn on / Save / Turn off via `POST /api/settings`).
  - Section 2: **Pair new phone** button (enabled when `remote.on`, `public_url` set, and a concrete non-`*` origin exists) -> calls `POST /api/mobile/pair/start` -> displays crisp white-framed `<img src="data:image/svg+xml;..." />` QR code, live `MM:SS` countdown from `5:00` (`expires_at`), **Copy pairing link** button (with `"Copied"` feedback), and auto-clears QR once a new device appears in `devices` (showing its 6-char SAS verification code prominently!).
  - Section 3: **Paired devices** list (`name`, 6-char mono `sas`, relative `last_seen_at`, **Revoke** button with inline 2-click confirm calling `DELETE /api/mobile/devices/:id`).

- [ ] **Step 4: Run tests, build `ui/` & lint**

Run: `/home/votie/.local/bin/node --test --import ./tests/support/setup.ts tests/ui/lines.test.ts tests/ui/*.test.ts && (cd ui && NODE_OPTIONS="--max-old-space-size=4096" /home/votie/.local/bin/npm run build) && ./node_modules/@biomejs/cli-win32-x64/biome.exe check < /dev/null`
Expected: PASS.

---

### Task 6: Mobile `KeyVault` (IndexedDB Non-Extractable), `E2eTransport` & `completePairing` (`mobile/src/`)

**Files:**
- Create: `mobile/src/keystore.ts`
- Modify: `mobile/src/machines.ts` (add `device_id: string | null`, `sas: string | null`, `upsertPaired`)
- Modify: `mobile/src/transport.ts` (add `E2eTransport`, `completePairing`, `parsePairingPayload`, `parsePairingLink`)
- Modify: `tests/mobile/machines.test.ts` (verify Phase 1 -> Phase 2 migration preserves old entries as `device_id: null, sas: null`)
- Create: `tests/mobile/e2e_transport.test.ts`

**Interfaces:**
- Consumes: `src/std/e2e.ts` (`generateEcdhKeyPair`, `deriveDeviceKeyBytes`, `importAesKey`, `sasCode`, `sealEnvelope`, `openEnvelope`, `openStreamFrame`, `b64uDecode`, `b64uEncode`, `DecryptError`, `ReplayError`), `src/core/wire.ts` (`PairingPayload`, `PairingFinishBody`, `PairingFinishReply`, `E2eEnvelope`, `E2eRpcRequest`, `E2eRpcResponse`, `E2eStreamOpen`, `E2eStreamFrame`, `ChannelMsg`), `parseSseChunks` (`mobile/src/transport.ts`).
- Produces:
  - `mobile/src/keystore.ts`:
    - `export interface StoredDeviceKey { readonly device_id: string; readonly key: CryptoKey; readonly next_seq: number; }`
    - `export interface KeyVault { get(deviceId: string): Promise<StoredDeviceKey | null>; put(entry: StoredDeviceKey): Promise<void>; allocateSeq(deviceId: string): Promise<{ key: CryptoKey; seq: number } | null>; remove(deviceId: string): Promise<void>; }`
    - `export class MemoryKeyVault implements KeyVault` (pure, zero DOM globals, for offline tests)
    - `export class IndexedDbKeyVault implements KeyVault` (uses `globalThis.indexedDB` dynamically so root `tsc` with Node types passes cleanly; stores `CryptoKey` with `extractable: false`)
  - `mobile/src/machines.ts`:
    - `Machine` adds `readonly device_id: string | null; readonly sas: string | null;`
    - `MachineStore.upsertPaired(input: { url: string; name: string; device_id: string; sas: string }): Machine`
  - `mobile/src/transport.ts`:
    - `export function parsePairingPayload(encoded: string): PairingPayload | null`
    - `export function parsePairingLink(raw: string): PairingPayload | null` (accepts full `https://.../#pair=...`, `#pair=...`, or raw base64url payload)
    - `export function completePairing(opts: { payload: PairingPayload; deviceName: string; vault: KeyVault; fetchFn?: typeof fetch }): Promise<{ ok: true; device_id: string; host: string; sas: string; url: string } | { ok: false; error: string }>`
    - `export class E2eTransport implements MachineTransport` (constructor `{ machine, vault, fetchFn?, now? }`; wraps `globalThis.fetch` unbound to avoid `Illegal invocation`; encrypts RPCs over `POST /api/mobile/rpc`, decodes `body_b64` to `Blob` in `blob()`, decrypts & verifies strictly monotonic `stream_seq` on `POST /api/mobile/stream`, returns `{ ok: false, status: 401, error: "Device revoked — pair again" }` on HTTP `401`)

- [ ] **Step 1: Write failing integration tests in `tests/mobile/e2e_transport.test.ts` and update `tests/mobile/machines.test.ts`**

Create `tests/mobile/e2e_transport.test.ts` *(pins Review Focus #4 & #5)*:
- Build a real in-process `luxebots` personal app (`createApp` + `MobileDevices` + `FakeBrain`) with an in-memory `fetch` adapter invoking `app.handler` directly (zero real sockets!).
- `test_completePairing_and_E2eTransport_interoperate_byte_for_byte_with_real_server`:
  1. Start pairing on server -> extract `pair_url` -> `parsePairingLink(pair_url)`.
  2. Call `completePairing({ payload, deviceName: "Test Phone", vault: new MemoryKeyVault(), fetchFn })` -> assert `ok: true`, stored `CryptoKey.extractable === false`, and `sas` matches server's `MobileDevices.status().devices[0].sas`.
  3. Create `E2eTransport` for that paired machine -> call `request({ method: "GET", path: "/api/projects" })`, `request({ method: "POST", path: "/api/lobby", repo: knownRepo, body: ... })`, `blob("/api/features/<id>/shots/home.png", knownRepo)` (verifying exact PNG bytes), and open `stream(knownRepo, ...)` receiving decrypted Vietnamese `ChannelMsg`!
  4. Revoke device on server -> assert live stream calls `onError` immediately and subsequent `E2eTransport.request` returns `{ ok: false, status: 401 }`.
- `test_E2eTransport_rejects_tampered_or_reordered_stream_frames`: feeds a reordered/tampered `E2eStreamFrame` and asserts `onError` fires and `onMessage` is NOT called.

- [ ] **Step 2: Run tests to verify they fail**

Run: `/home/votie/.local/bin/node --test --import ./tests/support/setup.ts tests/mobile/e2e_transport.test.ts tests/mobile/machines.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `mobile/src/keystore.ts`, update `mobile/src/machines.ts` and `mobile/src/transport.ts`**

- Keep `IndexedDbKeyVault` typed safely without referencing DOM-only globals at top-level (access `(globalThis as { indexedDB?: IDBFactory }).indexedDB` via minimal structural interface so root `tsc.exe` with Node types passes with 0 errors!).
- Serialize `allocateSeq(deviceId)` per device so concurrent RPCs get strictly distinct monotonic `seq` values (`1, 2, 3, ...`) with zero race condition!

- [ ] **Step 4: Run tests, typecheck & lint**

Run: `/home/votie/.local/bin/node --test --import ./tests/support/setup.ts tests/mobile/*.test.ts && ./node_modules/@typescript/typescript-win32-x64/lib/tsc.exe --noEmit -p . < /dev/null && (cd mobile && /home/votie/.local/bin/npx tsc --noEmit) && ./node_modules/@biomejs/cli-win32-x64/biome.exe check < /dev/null`
Expected: PASS.

---

### Task 7: Mobile `PairScreen`, Phase 1 Upgrade UX & `App.tsx` E2E Wiring (`mobile/src/`)

**Files:**
- Create: `mobile/src/components/PairScreen.tsx`
- Modify: `mobile/src/components/MachineModal.tsx` (paste pairing link + rename/remove with `KeyVault.remove` cleanup)
- Modify: `mobile/src/components/FleetHub.tsx` (show `"Pair required"` / `"Device revoked"` status with 1-tap **Pair** trigger; show SAS code badge on paired machines)
- Modify: `mobile/src/fleet.ts` (surface `"pair_required"` / `"revoked"` cleanly without hammering unencrypted remote URLs)
- Modify: `mobile/src/App.tsx` (wire `IndexedDbKeyVault` + `E2eTransport`, scrub `#pair=` immediately via `history.replaceState`, pass `PairScreen` route, handle `401` revoked cleanup)
- Modify: `mobile/src/styles/mobile.css` (PairScreen, SAS verify code pill, Pair-required row styling — following `frontend-design` restraint)
- Modify: `tests/mobile/fleet.test.ts` (verify unpaired / revoked machine handling)

**Interfaces:**
- Consumes: `IndexedDbKeyVault`, `KeyVault` (`mobile/src/keystore.ts`), `E2eTransport`, `completePairing`, `parsePairingPayload`, `parsePairingLink` (`mobile/src/transport.ts`), `MachineStore.upsertPaired` (`mobile/src/machines.ts`).
- Produces: Complete E2E-encrypted mobile PWA built cleanly to `mobile/dist/`.

- [ ] **Step 1: Add failing test in `tests/mobile/fleet.test.ts` for unpaired & revoked machines**

- Verify `probeMachine` returns `health: "offline"` with `"Device revoked — pair again"` when `transport.request` returns `status: 401`, and verify `Fleet` does not silently succeed on unpaired machines (`device_id === null`).

- [ ] **Step 2: Implement `PairScreen.tsx` and update `MachineModal.tsx`, `FleetHub.tsx`, `fleet.ts`, `App.tsx`, `mobile.css`**

- **Immediate hash scrub (`App.tsx`):** On mount and on `hashchange`, if `parseHash(location.hash).kind === "pair_reserved"`, capture the payload into React state and IMMEDIATELY call `window.history.replaceState(null, "", "#/")` so the pairing token never sits in browser history or referers (Review Focus #5).
- **`PairScreen.tsx`:** Displays machine name + HTTPS URL, pre-filled editable `16px` device label (e.g. `"iPhone"` / `"Android"`), gold **Pair this phone** CTA, error alert on expired/used/unreachable ticket, and on success shows the **6-character SAS verification code** (`K7M-4PX`) in crisp `JetBrains Mono` with instruction `"Confirm this code matches your computer"` + **Open projects** CTA.
- **`MachineModal.tsx`:** For adding a computer, offers a **Paste pairing link** input (with 1-tap Paste button if `navigator.clipboard.readText` is available) that parses the link and launches the pairing handshake — zero manual URL/token typing! Also supports renaming or removing an existing machine (deleting its IndexedDB key via `vault.remove(device_id)`).
- **`App.tsx`:** Uses `E2eTransport` for every paired machine (`machine.device_id !== null`). For any unpaired Phase 1 machine (`device_id === null`), never opens an unencrypted remote request — displays `"Pair required"` with a 1-tap **Pair** button opening `MachineModal` / `PairScreen`. On `401` revoked response, clears the revoked key and marks the machine for re-pairing.

- [ ] **Step 3: Run mobile tests, build `mobile/`, root typecheck & lint**

Run: `/home/votie/.local/bin/node --test --import ./tests/support/setup.ts tests/mobile/*.test.ts && (cd mobile && /home/votie/.local/bin/npm run build) && ./node_modules/@typescript/typescript-win32-x64/lib/tsc.exe --noEmit -p . < /dev/null && ./node_modules/@biomejs/cli-win32-x64/biome.exe check < /dev/null`
Expected: PASS (zero new deps, zero Monaco/Three.js in `mobile/dist/`, bundle stays compact).

---

### Task 8: Phase 2 Documentation Updates & Full Verification Gate

**Files:**
- Modify: `CLAUDE.md` (add `std/qr.ts`, `std/e2e.ts`, `core/mobile.ts`, `ui/routes/mobile.ts`, `ui/commands/mobile.ts`, `mobile/src/keystore.ts`; update layer list & `MobileCard` / `RemoteGate` notes)
- Modify: `docs/architecture/core.md` (add new layers, document strict `LocalOnly` lockdown, E2E protocol, `MOBILE_ALLOWLIST`, `MOBILE_COMMANDS`, known-project repo boundary)
- Modify: `docs/architecture/web-ui.md` (update `MobileCard` QR pairing + revocation and `mobile/` E2E section)
- Modify: `docs/guide.html` (update Mobile access section with step-by-step QR pairing, SAS verification, and device revocation)

- [ ] **Step 1: Update `CLAUDE.md`, `docs/architecture/core.md`, `docs/architecture/web-ui.md`, and `docs/guide.html`**

Keep all additions concise, English-only, LF line endings, dated `(2027-01-01, ...)` per `docs/standards.md`, zero "Claude" in product/feature names.

- [ ] **Step 2: Run all 5 verification gates**

Run:
1. `./node_modules/@typescript/typescript-win32-x64/lib/tsc.exe --noEmit -p . < /dev/null`
2. `./node_modules/@biomejs/cli-win32-x64/biome.exe check < /dev/null`
3. `/home/votie/.local/bin/node --test --import ./tests/support/setup.ts tests/qr.test.ts tests/e2e.test.ts tests/mobile_devices.test.ts tests/mobile_e2e_routes.test.ts tests/mobile_remote.test.ts tests/mobile/*.test.ts tests/ui/*.test.ts tests/layers.test.ts tests/diagrams.test.ts tests/server_routes.test.ts tests/settings_api.test.ts tests/http.test.ts tests/cli.test.ts tests/secrets.test.ts` (plus full 166+ file sweep)
4. `cd ui && NODE_OPTIONS="--max-old-space-size=4096" /home/votie/.local/bin/npm run build`
5. `cd mobile && /home/votie/.local/bin/npm run build`
6. `git status --short` (verify no secrets, no `mobile/dist`/`mobile/node_modules` tracked, leave commits to the human per `CLAUDE.md`).
