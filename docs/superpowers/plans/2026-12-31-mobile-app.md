# Multi-Machine Mobile Web App (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a standalone `mobile/` HTTPS PWA for `luxebots` that connects directly to multiple desktop `.exe` / CLI computers, aggregates projects and pending approvals across machines, dispatches tasks with minimal phone typing, streams live turns, and renders yellow-slip vertical diffs — with minimal live-toggled backend remote access and a clean Phase 2 E2E security seam.

**Architecture:** The existing `src/` Node 24 server adds a persisted `remote: { on, origins }` setting in `settings.json` enforced dynamically by `RemoteGate` (preserving loopback same-origin for the Electron `.exe` window and defaulting to unchanged `OwnHostOnly` when off), plus `running` on `ProjectRow` and `host` on `StatusBody`. A standalone `mobile/` React 19 + Vite 6 PWA reuses `src/core/wire.ts` types, pure modules from `ui/src/`, and Lucide SVG / face assets from `ui/public/assets/`, routing all network I/O through a narrow `MachineTransport` interface (`DirectTransport` over `fetch` + streaming SSE with `x-luxebots-repo`, and `FakeMachineTransport` for offline tests).

**Tech Stack:** Node.js >= 24, TypeScript (`strict`, `erasableSyntaxOnly`, `verbatimModuleSyntax`), React 19, Vite 6, plain CSS (`Be Vietnam Pro` + `JetBrains Mono`), `node:test`, Biome. Zero new third-party dependencies beyond packages already in `package.json` and `ui/package.json`.

**Spec:** `docs/superpowers/specs/2026-12-31-mobile-app-design.md`

## Global Constraints

- Node.js >= 24 runs `src/` TypeScript directly; `tsconfig.json` uses `strict`, `erasableSyntaxOnly` (no `enum`, no `namespace`, no parameter properties), `verbatimModuleSyntax` (`import type`), and explicit `.ts` import extensions.
- No third-party npm packages beyond those already in `package.json`, `ui/package.json`, and `desktop/package.json`; `mobile/package.json` uses only `react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `typescript`, `@types/react`, `@types/react-dom`.
- Formatting & lint via Biome (`npm run lint`: 2-space indent, 100 columns, `recommended` rules); every file uses LF line endings (`.gitattributes`).
- Layer rule (`tests/layers.test.ts`): `src/` modules import only from inner layers; no same-layer sibling imports outside `memory`, `orchestrator`, `ui`.
- Naming (`docs/standards.md`): server files `snake_case.ts`; React components `PascalCase.tsx`; pure web modules `lowercase.ts`; class/type `PascalCase` nouns (no `Manager`, `Helper`, `Util`); wire/disk fields `snake_case`; tests `test_<behaviour_sentence>`.
- All code, comments, JSDoc, UI copy, and `docs/` in English; never include "Claude" in product or feature names.
- Visual system (`CLAUDE.md`, spec Section 8): dark warm shell (`#161513`) by default, no violet anywhere, gold (`#ffcb47`) strictly for the human side, green (`#6fce8f`) strictly for running agents, yellow folded-paper slip (`#fff2c6`) as the one loud element, Lucide SVGs from `ui/public/assets/icons/` only (no Unicode/emoji icons), `44px` minimum touch targets, `16px` minimum input font size.
- Offline tests only (`node:test`, `FakeBrain`, `FakeMachineTransport`, never the network).
- Agents never run `git commit` (`CLAUDE.md`); leave git commits to the human.

## Review Focus

1. **Windows paths, spaces, and Vietnamese folder names in hash routes and `x-luxebots-repo`:** Repos on Windows `.exe` hosts (e.g. `C:\Users\Nguyễn\My Project`) must percent-encode cleanly in `x-luxebots-repo` (never throwing `ByteString` errors in `fetch()`) and round-trip losslessly through `#/m/<id>/p/<repo>/c/<chat>`. *(Pinned in Task 3 `tests/mobile/nav.test.ts` and Task 4 `tests/mobile/transport.test.ts`.)*
2. **SSE chunks split mid-JSON or mid-multibyte UTF-8 character:** Incremental chunk decoding in `DirectTransport.stream()` must use `{ stream: true }` on `TextDecoder` and buffer partial frames across chunks without corrupting Vietnamese deltas or dropping events. *(Pinned in Task 4 `tests/mobile/transport.test.ts`.)*
3. **Rapid Machine A -> Machine B or Project 1 -> Project 2 switching race:** Stale async responses resolving after a switch must be dropped via `Latest` so Machine A's chats/slips never overwrite Machine B's state. *(Pinned in Task 6 `tests/mobile/session.test.ts`.)*
4. **Electron desktop loopback preservation when remote access is enabled:** Enabling `/settings remote on https://mobile.example.com` must still accept same-origin loopback requests (`Origin: http://127.0.0.1:8765`), reject unlisted cross-origin writes with `403`, and restore strict `OwnHostOnly` immediately on `/settings remote off` without restarting the server. *(Pinned in Task 1 `tests/mobile_remote.test.ts`.)*
5. **Sleeping or unreachable PC must never stall healthy machines in `Fleet`:** When one machine times out or fails with `status: 0`, `pollFleet` must still resolve promptly with online machines' projects and counts, marking only the unreachable machine `offline` with an actionable error. *(Pinned in Task 5 `tests/mobile/fleet.test.ts`.)*

---

### Task 1: Backend Live Remote Policy, `RemoteGate`, `host` & `running` Counts

**Files:**
- Modify: `src/core/wire.ts`
- Modify: `src/core/settings.ts`
- Modify: `src/chat/turns.ts`
- Modify: `src/chat/lobby.ts`
- Modify: `src/ui/http.ts`
- Modify: `src/ui/server.ts`
- Modify: `src/ui/projects.ts`
- Modify: `src/ui/routes/chat.ts`
- Modify: `src/ui/commands/setup.ts`
- Modify: `src/cli.ts`
- Modify: `tests/server_routes.test.ts`
- Create: `tests/mobile_remote.test.ts`

**Interfaces:**
- Consumes: existing `Settings`, `Turns`, `Lobby`, `Projects`, `createApp`, `OwnHostOnly`, `SameOrigin`, `setupCommands`, `settingsStatus`, `personalApp`, `startServer`.
- Produces:
  - `src/core/wire.ts`: `ProjectRow` gains `running: number`; `StatusBody` gains `host: string`; `SettingsStatus` gains `remote: RemoteStatus` where `export interface RemoteStatus { on: boolean; origins: string[]; }`.
  - `src/core/settings.ts`: `Settings.remote(): RemoteConfig` (`{ readonly on: boolean; readonly origins: readonly string[] }`), `Settings.setRemote(on: boolean, origins?: readonly string[]): void`, and pure `validRemoteOrigin(raw: string): string | null`.
  - `src/chat/turns.ts` & `src/chat/lobby.ts`: `Turns.activeCount(): number` and `Lobby.activeCount(): number`.
  - `src/ui/http.ts`: `export type RemotePolicy = () => { readonly on: boolean; readonly origins: readonly string[] };` and `export function RemoteGate(policy: RemotePolicy, next: Handler): Handler`.
  - `src/ui/server.ts`: `AppOptions` gains `readonly remote?: RemotePolicy`.
  - `src/ui/projects.ts`: `Server` gains `readonly host?: string`; `Projects.list(user)` returns `{ repo, waiting, running }[]`.
  - `src/ui/commands/setup.ts`: `/settings remote on <origin...>` and `/settings remote off`.

- [ ] **Step 1: Write the failing backend remote & status tests in `tests/mobile_remote.test.ts`**

Create `tests/mobile_remote.test.ts` with three focused scenario tests covering all backend requirements and Review Focus #4:
1. `test_personal_install_with_remote_off_keeps_own_host_only_and_same_origin`: verifies foreign `Host` header gets `403`, cross-origin `POST /api/lobby` gets `403`, and `GET /api/status` returns a non-empty string `host`.
2. `test_settings_remote_toggles_live_preserves_loopback_and_scopes_requests_by_repo_header`:
   - Start a `personalApp` wired with a live `Settings` `remote` policy and two repo dirs (`repoA`, `repoB`).
   - Toggle on via `POST /api/settings` `{ command: "/settings remote on https://mobile.example.com" }`; assert `settings.remote()` persists `{ on: true, origins: ["https://mobile.example.com"] }`.
   - Assert `OPTIONS /api/projects` with `Origin: https://mobile.example.com` returns `204` with `access-control-allow-origin: https://mobile.example.com` and `access-control-allow-headers` containing `x-luxebots-repo`.
   - Assert `GET /api/projects` with foreign `Host: my-pc.tailnet.ts.net` and `Origin: https://mobile.example.com` returns `200`.
   - Assert cross-origin `POST /api/lobby` from `Origin: https://mobile.example.com` with `x-luxebots-repo: encodeURIComponent(repoB)` targets `repoB` while `projects.current("")` stays on `repoA` (never flipping desktop active project).
   - Assert same-origin loopback `POST /api/lobby` with `Origin: http://127.0.0.1:<port>` still succeeds (`200`, Review Focus #4).
   - Assert unlisted `Origin: https://evil.example.com` on `GET` or `POST` returns `403` with `{ error: "origin not allowed" }`.
   - Toggle off via `/settings remote off`; assert foreign `Host` and cross-origin requests immediately return `403` without restarting the server.
3. `test_projects_list_reports_live_running_count_and_invalid_remote_origins_are_refused`:
   - Hold a `FakeBrain` turn open on `repoA`; assert `GET /api/projects` reports `{ repo: repoA, waiting: 0, running: 1 }`; release the turn and assert `running: 0`.
   - Assert `validRemoteOrigin` rejects `http://192.168.1.5:8765`, `javascript:alert(1)`, empty string, and accepts `https://mobile.example.com/`, `http://localhost:5173`, `http://127.0.0.1:5173`, `*` (stripping trailing slashes).

- [ ] **Step 2: Run the new test to verify it fails**

Run: `node --test --import ./tests/support/setup.ts tests/mobile_remote.test.ts`
Expected: FAIL (missing `remote` on `Settings`, `RemoteGate`, `running` on `ProjectRow`, `host` on `StatusBody`).

- [ ] **Step 3: Implement wire types, `Settings.remote`, `Turns.activeCount`, `RemoteGate`, routes, command & CLI wiring**

1. `src/core/wire.ts`: add `RemoteStatus`, `remote: RemoteStatus` on `SettingsStatus`, `running: number` on `ProjectRow`, `host: string` on `StatusBody`.
2. `src/core/settings.ts`: add `validRemoteOrigin(raw: string): string | null` (allows `https://...`, `http://localhost[:port]`, `http://127.0.0.1[:port]`, `http://[::1][:port]`, or literal `*`; normalizes to `url.origin` without trailing slash), persist optional `remote?: { on: boolean; origins: string[] }` in `Data` + `read()`, add `remote()` and `setRemote(on, origins?)`, include remote line in `describe()` when enabled.
3. `src/chat/turns.ts` & `src/chat/lobby.ts`: add `activeCount(): number` on `Turns` (`return this.handles.size`) and forward `Lobby.activeCount(): number`.
4. `src/ui/http.ts`: export `RemotePolicy` and `RemoteGate(policy, next)`:
   - When `!policy().on`, delegate straight to `OwnHostOnly(SameOrigin(next))`.
   - When `policy().on`, inspect `req.headers.origin`:
     - No `Origin`: allow through.
     - Same-origin loopback (`OWN_HOST.test(host)` and `netloc(origin) === host`): allow through.
     - Otherwise check `origins.includes("*") || origins.includes(origin)`: if false, answer `403` `{ error: "origin not allowed" }`; if true, set CORS headers (`access-control-allow-origin`, `access-control-allow-methods: GET, POST, DELETE, OPTIONS`, `access-control-allow-headers: content-type, authorization, x-luxebots-repo`, `access-control-max-age: 86400`, `vary: Origin`), answer `204` on `OPTIONS`, else call `next`.
5. `src/ui/server.ts`: add `readonly remote?: RemotePolicy` to `AppOptions`; for personal installs (`users === null`), return `RemoteGate(remote ?? (() => ({ on: false, origins: [] })), router(routes))`.
6. `src/ui/projects.ts`: add `readonly host?: string` to `Server`; in `Projects.list(user)`, compute `running` on built projects as `p.lobby.activeCount() + activeFeatureCount(p)` (features whose state is neither terminal nor waiting at a gate, `0` if not built).
7. `src/ui/routes/chat.ts`: set `host: s.host ?? hostname()` in `status()` (import `hostname` from `node:os`).
8. `src/ui/commands/setup.ts`: handle `parts[0] === "remote"` in `settingsCmd` (`/settings remote off`, `/settings remote on <origin...>` validating via `validRemoteOrigin` and printing usage on invalid/missing origin), and include `remote: { on: r.on, origins: [...r.origins] }` in `settingsStatus`.
9. `src/cli.ts`: pass `remote` policy into `createApp` combining `settings.remote()` with optional `--remote <origin>` repeatable CLI flag and optional `--host <addr>` bind address (default `"127.0.0.1"`). Log a stderr warning on startup when remote is active.
10. Update the strict `assert.deepEqual` in `tests/server_routes.test.ts` (around line 502) from `{ repo: project.repo, waiting: 1 }` to `{ repo: project.repo, waiting: 1, running: 0 }`, and update any `SettingsStatus` test fixture if needed.

- [ ] **Step 4: Run backend tests, layer test, typecheck & lint**

Run: `node --test --import ./tests/support/setup.ts tests/mobile_remote.test.ts tests/server_routes.test.ts tests/layers.test.ts && npm run check && npm run lint`
Expected: PASS (all tests green, zero type or lint errors).

---

### Task 2: Desktop Settings › Connections Mobile Access Card (`ui/`)

**Files:**
- Modify: `ui/src/lines.ts`
- Create: `ui/src/components/MobileCard.tsx`
- Modify: `ui/src/components/Connections.tsx`
- Modify: `tests/ui/lines.test.ts`

**Interfaces:**
- Consumes: `SettingsStatus` (`src/core/wire.ts`), `useResource`, `useRun`, `TabStatus` (`ui/src/components/shared.tsx`), `POST /api/settings`.
- Produces:
  - `ui/src/lines.ts`: `export function remoteLine(on: boolean, origins: string): string`
  - `ui/src/components/MobileCard.tsx`: default React component rendered inside `Connections.tsx` for personal installs (`GET /api/settings` -> `SettingsStatus.remote`).

- [ ] **Step 1: Write the failing test in `tests/ui/lines.test.ts`**

Add a table-driven test `test_remoteLine_formats_settings_remote_commands` covering:
- `remoteLine(false, "")` -> `"/settings remote off"`
- `remoteLine(false, "https://mobile.example.com")` -> `"/settings remote off"`
- `remoteLine(true, "https://mobile.example.com")` -> `"/settings remote on https://mobile.example.com"`
- `remoteLine(true, " https://a.example.com, https://b.example.com ")` -> `"/settings remote on https://a.example.com https://b.example.com"`
- `remoteLine(true, "   ")` -> `""` (caller disables Turn on button when empty)

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --import ./tests/support/setup.ts tests/ui/lines.test.ts`
Expected: FAIL (`remoteLine` not exported).

- [ ] **Step 3: Implement `remoteLine`, `MobileCard.tsx`, and mount in `Connections.tsx`**

1. `ui/src/lines.ts`: implement `remoteLine(on: boolean, origins: string): string` splitting on whitespace or commas, trimming empty tokens.
2. `ui/src/components/MobileCard.tsx`: folded `<details className="card">` matching `GitCard`/`McpCard` visual style (hidden on `gone` 403/404):
   - `<summary>`: heading `Mobile access` with current state (`on · <origins>` or `off`).
   - Controlled text input for allowed HTTPS mobile web origin(s) (placeholder `https://mobile.example.com`), initialized from `data.remote.origins.join(", ")`.
   - Buttons: **Turn on** / **Save** (disabled when `remoteLine(true, input) === ""`) and **Turn off** (shown when `data.remote.on`), invoking `POST /api/settings` via `useRun`.
   - Plain note explaining that each PC also needs an HTTPS tunnel/reverse proxy (such as `tailscale serve https / http://127.0.0.1:8765`) pointing to this port, and that Phase 1 remote access is for private networks until E2E pairing is added.
   - `TabStatus` for reply/error feedback.
3. `ui/src/components/Connections.tsx`: render `<MobileCard />` after `<GitCard />`.

- [ ] **Step 4: Run tests and build `ui/`**

Run: `node --test --import ./tests/support/setup.ts tests/ui/lines.test.ts && cd ui && npm run build && cd .. && npm run lint`
Expected: PASS (`ui/dist` builds cleanly, tests and lint green).

---

### Task 3: Mobile Module Scaffold, `MachineStore` & Hash Router (`mobile/`)

**Files:**
- Create: `mobile/package.json`
- Create: `mobile/tsconfig.json`
- Create: `mobile/vite.config.ts`
- Create: `mobile/index.html`
- Create: `mobile/public/manifest.webmanifest`
- Create: `mobile/public/sw.js`
- Create: `mobile/src/machines.ts`
- Create: `mobile/src/nav.ts`
- Modify: `biome.json` (add `"mobile/src/**/*.ts"`, `"mobile/src/**/*.tsx"`)
- Modify: `.gitignore` (add `mobile/dist/` and `mobile/node_modules/`)
- Create: `tests/mobile/machines.test.ts`
- Create: `tests/mobile/nav.test.ts`

**Interfaces:**
- Consumes: `ui/public/assets/` (served/copied by Vite plugin; zero asset duplication in git).
- Produces:
  - `mobile/src/machines.ts`:
    - `export interface Machine { readonly id: string; readonly name: string; readonly url: string; readonly added_at: number; }`
    - `export interface KeyValueStore { getItem(key: string): string | null; setItem(key: string, value: string): void; }`
    - `export class MachineError extends Error {}`
    - `export function normalizeMachineUrl(raw: string): string | null`
    - `export class MachineStore` with `list(): readonly Machine[]`, `get(id: string): Machine | null`, `add(input: { url: string; name?: string }): Machine`, `rename(id: string, name: string): Machine`, `remove(id: string): boolean`.
  - `mobile/src/nav.ts`:
    - `export type MobileRoute = { kind: "fleet" } | { kind: "project"; machineId: string; repo: string } | { kind: "chat"; machineId: string; repo: string; chat: string } | { kind: "dispatch"; machineId: string | null; repo: string | null } | { kind: "pair_reserved"; payload: string };`
    - `export function parseHash(hash: string): MobileRoute`
    - `export function formatHash(route: MobileRoute): string`

- [ ] **Step 1: Write failing tests in `tests/mobile/machines.test.ts` and `tests/mobile/nav.test.ts`**

1. `tests/mobile/machines.test.ts`:
   - `test_normalizeMachineUrl_validates_and_normalizes_origins`: table covering `"pc.tailnet.ts.net"` -> `"https://pc.tailnet.ts.net"`, `"https://pc.tailnet.ts.net/"` -> `"https://pc.tailnet.ts.net"`, `"https://pc.tailnet.ts.net/sub/"` -> `"https://pc.tailnet.ts.net/sub"`, `"http://localhost:8765/"` -> `"http://localhost:8765"`, `"http://127.0.0.1:8765"` -> `"http://127.0.0.1:8765"`, `"http://192.168.1.5:8765"` -> `null`, `"ftp://a.com"` -> `null`, `""` -> `null`, `"not a url"` -> `null`.
   - `test_MachineStore_persists_deduplicates_renames_removes_and_recovers_from_corrupt_storage`: uses an in-memory `KeyValueStore` fake + injected clock/id generator; verifies add, duplicate normalized URL throwing `MachineError`, rename, remove, and safe empty fallback on malformed JSON in storage.
2. `tests/mobile/nav.test.ts` *(pins Review Focus #1)*:
   - `test_hash_routes_round_trip_windows_vietnamese_and_special_paths`: table covering `fleet`, `project` with `C:\Users\Nguyễn\My Project` and `/home/user/shop-web`, `chat` with `""` (default chat) and `web:00ab12cd`, `dispatch` with and without prefilled target, `pair_reserved` (`#pair=abc123`), and malformed hashes falling back cleanly to `{ kind: "fleet" }`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test --import ./tests/support/setup.ts tests/mobile/machines.test.ts tests/mobile/nav.test.ts`
Expected: FAIL (files do not exist).

- [ ] **Step 3: Scaffold `mobile/` and implement `machines.ts` and `nav.ts`**

1. Create `mobile/package.json` using ONLY dependencies already in `ui/package.json` (`react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `typescript`, `@types/react`, `@types/react-dom`), scripts `dev`, `start`, `build` (`tsc --noEmit && vite build`).
2. Create `mobile/tsconfig.json` (`strict`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `noEmit`, `allowImportingTsExtensions`, `jsx: "react-jsx"`, `include: ["src"]`).
3. Create `mobile/vite.config.ts` with a ~20-line inline plugin that serves `../ui/public/assets` under `/assets/` in dev (`configureServer`) and copies `../ui/public/assets` into `dist/assets` on `closeBundle`, with `build: { outDir: "dist", emptyOutDir: true }` and `server.fs.allow: [".."]` so imports from `../src/core/wire.ts` and `../ui/src/` resolve cleanly.
4. Create `mobile/index.html` (`viewport-fit=cover`, Google Fonts for `Be Vietnam Pro` & `JetBrains Mono`, manifest link, `/assets/icon.svg` favicon), `mobile/public/manifest.webmanifest` (`display: "standalone"`, `background_color: "#161513"`, `theme_color: "#161513"`), and `mobile/public/sw.js` (caches app shell static files only; bypasses any cross-origin request or `/api/*` path).
5. Implement `mobile/src/machines.ts` and `mobile/src/nav.ts` matching exact interfaces above. *(Keep all pure `mobile/src/*.ts` modules free of DOM globals like `window`/`document`/`localStorage` so root `npm run check` (`tsc --noEmit` with Node types) and `node --test` both pass cleanly; pass `localStorage` in from `App.tsx`.)*
6. Update `biome.json` `files.includes` to include `"mobile/src/**/*.ts"` and `"mobile/src/**/*.tsx"`, and add `mobile/dist/` and `mobile/node_modules/` to `.gitignore`.
7. Install `mobile/` packages (`cd mobile && npm install`) using only the approved React/Vite/TypeScript dependencies in `mobile/package.json`.

- [ ] **Step 4: Run tests, typecheck, and lint**

Run: `node --test --import ./tests/support/setup.ts tests/mobile/machines.test.ts tests/mobile/nav.test.ts && npm run check && npm run lint`
Expected: PASS.

---

### Task 4: `MachineTransport` Port, `DirectTransport` (fetch + streaming SSE) & `FakeMachineTransport`

**Files:**
- Create: `mobile/src/transport.ts`
- Create: `tests/mobile/transport.test.ts`

**Interfaces:**
- Consumes: `Machine` (`mobile/src/machines.ts`), `Called` (`ui/src/api.ts`), `ChannelMsg` (`src/core/wire.ts`).
- Produces (`mobile/src/transport.ts`):
  - `export interface TransportRequest { readonly method: "GET" | "POST" | "DELETE"; readonly path: string; readonly repo?: string; readonly body?: unknown; readonly signal?: AbortSignal; }`
  - `export interface StreamHandlers { readonly onMessage: (msg: ChannelMsg) => void; readonly onOpen?: () => void; readonly onError?: (err: string) => void; }`
  - `export interface MachineTransport { readonly machine: Machine; request<T>(req: TransportRequest): Promise<Called<T>>; blob(path: string, repo?: string, signal?: AbortSignal): Promise<Called<Blob>>; stream(repo: string, handlers: StreamHandlers): () => void; }`
  - `export class DirectTransport implements MachineTransport` (constructor `{ machine, fetchFn?, token? }`)
  - `export class FakeMachineTransport implements MachineTransport` (in-memory fake for offline tests: `onRequest`, `onBlob`, `emit(repo, msg)`, `failStream(repo, err)`, `requests` log).
  - `export function parseSseChunks(reader: ReadableStreamDefaultReader<Uint8Array>, onData: (payload: string) => void): Promise<void>`

- [ ] **Step 1: Write failing tests in `tests/mobile/transport.test.ts`**

Write tests covering Review Focus #1 and #2:
1. `test_DirectTransport_sends_percent_encoded_repo_header_and_maps_http_and_network_errors`:
   - Sends `repo: "C:\\Users\\Nguyễn\\My Project"` and asserts header `x-luxebots-repo` is Latin-1 safe `encodeURIComponent(repo)` (never throws `ByteString` error).
   - Verifies JSON `200`, error JSON `409` (`{ ok: false, error, status: 409 }`), non-JSON `500`, rejected fetch (`status: 0`), and `blob()` returning `{ ok: true, body: Blob }`.
2. `test_DirectTransport_stream_parses_split_utf8_and_crlf_sse_frames_and_aborts_on_close`:
   - Feeds a `ReadableStream<Uint8Array>` whose chunks intentionally split a Vietnamese multibyte UTF-8 character (`"Đăng nhập"`) across two chunks, splits a `data:` JSON line across two chunks, interleaves `: ping\r\n\r\n` comments, and mixes `\r\n\r\n` and `\n\n` delimiters.
   - Asserts `onOpen` fires once and every `ChannelMsg` arrives intact with exact Vietnamese text.
   - Calls returned `close()` and asserts the `AbortSignal` passed to `fetch` is aborted without firing `onError`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --import ./tests/support/setup.ts tests/mobile/transport.test.ts`
Expected: FAIL (`transport.ts` does not exist).

- [ ] **Step 3: Implement `mobile/src/transport.ts`**

- `DirectTransport.request`: constructs `${machine.url}${req.path}`, sets `x-luxebots-repo: encodeURIComponent(req.repo)` when `req.repo !== undefined`, sets `authorization: Bearer ${token}` if provided, delegates JSON/error decoding cleanly without throwing.
- `DirectTransport.blob`: same headers, returns `{ ok: true, body: await res.blob() }` on `res.ok`, normalized error otherwise.
- `parseSseChunks`: uses `new TextDecoder("utf-8")` with `{ stream: true }`, accumulates string buffer, splits complete events on `/\r?\n\r?\n/`, extracts `data:` lines (ignoring `: ping` comment lines), invokes `onData`.
- `DirectTransport.stream`: opens `fetch` with `Accept: text/event-stream`, calls `onOpen` on `200` + readable body, pipes through `parseSseChunks`, parses JSON into `ChannelMsg`, calls `onError` on non-abort failures; `close()` aborts the `AbortController`.
- `FakeMachineTransport`: implements full `MachineTransport` interface cleanly beside `DirectTransport`.

- [ ] **Step 4: Run tests and lint**

Run: `node --test --import ./tests/support/setup.ts tests/mobile/transport.test.ts && npm run lint`
Expected: PASS.

---

### Task 5: Multi-Machine `Fleet` Poller & `QuickDispatch` Pure Logic

**Files:**
- Create: `mobile/src/fleet.ts`
- Create: `mobile/src/dispatch.ts`
- Create: `tests/mobile/fleet.test.ts`
- Create: `tests/mobile/dispatch.test.ts`

**Interfaces:**
- Consumes: `Machine`, `KeyValueStore` (`mobile/src/machines.ts`), `MachineTransport`, `FakeMachineTransport` (`mobile/src/transport.ts`), `StatusBody`, `ProjectRow` (`src/core/wire.ts`), `lobbyBody` (`ui/src/api.ts`), `Mode`, `Place` (`ui/src/types.ts`).
- Produces:
  - `mobile/src/fleet.ts`:
    - `export type MachineHealth = "checking" | "online" | "offline";`
    - `export interface MachineSnapshot { readonly machine: Machine; readonly health: MachineHealth; readonly error: string | null; readonly status: StatusBody | null; readonly projects: readonly ProjectRow[]; readonly updated_at: number; }`
    - `export interface UrgentProject { readonly machine_id: string; readonly machine_name: string; readonly repo: string; readonly waiting: number; readonly running: number; }`
    - `export interface FleetSnapshot { readonly machines: readonly MachineSnapshot[]; readonly urgent: readonly UrgentProject[]; readonly total_waiting: number; readonly total_running: number; }`
    - `export function probeMachine(transport: MachineTransport, now: () => number, timeoutMs?: number): Promise<MachineSnapshot>`
    - `export function pollFleet(transports: readonly MachineTransport[], now: () => number, timeoutMs?: number): Promise<FleetSnapshot>`
    - `export function buildFleetSnapshot(snapshots: readonly MachineSnapshot[]): FleetSnapshot`
  - `mobile/src/dispatch.ts`:
    - `export interface DispatchPick { readonly mode: Mode; readonly place: Place; readonly model: string; readonly effort: string; }`
    - `export const REJECT_PRESETS: readonly string[]`
    - `export function newMobileChatId(randomHex?: () => string): string`
    - `export class DispatchDefaults` (`get(machineId, repo): DispatchPick`, `set(machineId, repo, pick): void`)
    - `export function buildDispatchPayload(input: { text: string; chat: string; pick: DispatchPick; status: Pick<StatusBody, "flows" | "copies"> | null; images?: readonly Pick<Pic, "media_type" | "data">[] }): { ok: true; body: ReturnType<typeof lobbyBody> } | { ok: false; error: string }`

- [ ] **Step 1: Write failing tests in `tests/mobile/fleet.test.ts` and `tests/mobile/dispatch.test.ts`**

1. `tests/mobile/fleet.test.ts` *(pins Review Focus #5)*:
   - `test_pollFleet_isolates_offline_or_slow_machine_and_sorts_urgent_projects`:
     - 3 `FakeMachineTransport`s: Machine A (`online`, 2 projects: 2 waiting / 1 running and 0 waiting / 1 running), Machine B (`offline` / timeout exceeding `timeoutMs: 30`), Machine C (`online`, 1 project: 3 waiting / 0 running).
     - Asserts `pollFleet` completes without throwing, `total_waiting === 5`, `total_running === 2`, Machine B has `health: "offline"` and non-empty actionable `error`, and `urgent` is ordered `[Machine C (3), Machine A (2)]`.
2. `tests/mobile/dispatch.test.ts`:
   - `test_dispatch_clamps_capabilities_persists_per_project_defaults_and_generates_valid_chat_ids`:
     - Verifies `newMobileChatId` produces `web:<8 lowercase hex>` matching `/:/.test(id)`.
     - Verifies `buildDispatchPayload` clamps `mode: "team"` -> `"one"` when `status.flows === false`, clamps `place: "copy"` -> `"folder"` when `status.copies === false`, rejects empty text + empty images, and allows image-only messages.
     - Verifies `DispatchDefaults` remembers separate picks per `(machineId, repo)` in `KeyValueStore`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test --import ./tests/support/setup.ts tests/mobile/fleet.test.ts tests/mobile/dispatch.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `mobile/src/fleet.ts` and `mobile/src/dispatch.ts`**

- `probeMachine`: creates an `AbortController` + timer (`timeoutMs = 5000`), calls `GET /api/status` and `GET /api/projects` in parallel via `transport.request`, clears timer in `finally`; on failure returns `health: "offline"` with clear actionable message (`"Could not reach machine. Check that luxebots is running with Mobile access enabled."` when `status === 0`).
- `pollFleet`: runs `Promise.all(transports.map(...))` (never rejects because `probeMachine` catches all errors) and returns `buildFleetSnapshot(results)`.
- `buildDispatchPayload` reuses `lobbyBody` from `../../ui/src/api.ts`.

- [ ] **Step 4: Run tests and lint**

Run: `node --test --import ./tests/support/setup.ts tests/mobile/fleet.test.ts tests/mobile/dispatch.test.ts && npm run lint`
Expected: PASS.

---

### Task 6: `ProjectSession` Live State, Stale-Reply Guard & Reconnect Backoff

**Files:**
- Create: `mobile/src/session.ts`
- Create: `tests/mobile/session.test.ts`

**Interfaces:**
- Consumes: `MachineTransport`, `FakeMachineTransport` (`mobile/src/transport.ts`), `Latest` (`ui/src/api.ts`), `ChannelMsg`, `Chat`, `FeatureSummary`, `QueuedMsg`, `SlipMsg`, `StatusBody`, `ChangeBody`, `ChangeDiffBody`, `SettingsStatus` (`src/core/wire.ts`), `slipId` (`ui/src/slips.ts`).
- Produces (`mobile/src/session.ts`):
  - `export type StreamState = "connecting" | "live" | "reconnecting" | "closed";`
  - `export interface SessionState { readonly machineId: string; readonly repo: string; readonly streamState: StreamState; readonly status: StatusBody | null; readonly settings: SettingsStatus | null; readonly chats: readonly Chat[]; readonly slips: readonly SlipMsg[]; readonly features: readonly FeatureSummary[]; readonly queues: Readonly<Record<string, readonly QueuedMsg[]>>; readonly running: ReadonlySet<string>; readonly activeChat: string | null; readonly log: readonly ChannelMsg[]; readonly change: ChangeBody["change"]; readonly error: string | null; }`
  - `export function applyStreamMessage(state: SessionState, msg: ChannelMsg): { state: SessionState; refreshLists?: boolean; refreshChange?: boolean }` (pure reducer backed by a `Record<ChannelMsg["type"], ...>` handler map — OCP, no giant switch)
  - `export function nextBackoffMs(attempt: number): number` (`1000, 2000, 4000, 8000, 15000` capped)
  - `export class ProjectSession` (DI: `{ transport, repo, schedule?, onState }`): `open()`, `selectChat(chatId: string | null)`, `refreshLists()`, `refreshChange(chatId: string)`, `loadDiff(chatId: string, file: string): Promise<Called<ChangeDiffBody>>`, `answerSlip(...)`, `actCopy(...)`, `actFeature(fid, action, reason?)`, `send(...)`, `stop(chatId)`, `reconnectNow()`, `close()`.

- [ ] **Step 1: Write failing tests in `tests/mobile/session.test.ts`**

Write tests covering Review Focus #3 and live stream behavior:
1. `test_applyStreamMessage_handles_every_channel_msg_kind_without_mutating_prior_state`:
   - Verifies `human`, `delta` (appends/updates live text), `text`, `turn` (adds/removes from `running`, triggers `refreshLists` + `refreshChange` on turn end), `ask` (upserts slip by `slipId`), `decision` (removes slip), `state` (triggers feature refresh), `project` / `connections` (ignored safely on mobile).
2. `test_ProjectSession_drops_stale_chat_loads_on_rapid_switch_and_resyncs_after_stream_drop`:
   - Uses `FakeMachineTransport` with deferred promises: call `selectChat("web:1")`, immediately call `selectChat("web:2")`, resolve `"web:2"` first, then resolve `"web:1"` late -> asserts `state.activeChat === "web:2"` and `state.log` holds `"web:2"`'s lines only (Review Focus #3).
   - Trigger `failStream` -> asserts `streamState === "reconnecting"`, scheduled backoff follows `1000 -> 2000 -> 4000 -> 8000 -> 15000`, and when the stream reopens, `refreshLists()` runs automatically to recover missed slips/turns.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --import ./tests/support/setup.ts tests/mobile/session.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `mobile/src/session.ts`**

- Implement `applyStreamMessage` with a typed `Record<ChannelMsg["type"], ...>` handler table so adding a new `ChannelMsg` type in `wire.ts` is checked by TypeScript.
- Implement `ProjectSession` using two `Latest` instances (`listGate`, `chatGate`), injectable timer (`schedule` defaulting to `setTimeout`/`clearTimeout`) for deterministic backoff testing, and full cleanup in `close()`.

- [ ] **Step 4: Run tests and lint**

Run: `node --test --import ./tests/support/setup.ts tests/mobile/session.test.ts && npm run lint`
Expected: PASS.

---

### Task 7: Mobile Styles, Shared Primitives (`Icon`, `Face`) & Fleet / Task / Dispatch Screens

**Files:**
- Create: `mobile/src/styles/tokens.css`
- Create: `mobile/src/styles/mobile.css`
- Create: `mobile/src/components/Icon.tsx`
- Create: `mobile/src/components/Face.tsx`
- Create: `mobile/src/components/FleetHub.tsx`
- Create: `mobile/src/components/MachineModal.tsx`
- Create: `mobile/src/components/TaskList.tsx`
- Create: `mobile/src/components/QuickDispatch.tsx`

**Interfaces:**
- Consumes: `FleetSnapshot`, `MachineSnapshot`, `UrgentProject` (`mobile/src/fleet.ts`), `Machine` (`mobile/src/machines.ts`), `DispatchPick`, `buildDispatchPayload` (`mobile/src/dispatch.ts`), `initials`, `tints` (`ui/src/projects.ts`), `repoName` (`ui/src/dock.ts`), `groupChats`, `standings`, `ChatRow` (`ui/src/chats.ts`), `roleName` (`ui/src/fmt.ts`), `ui/public/assets/icons/*.svg` & `ui/public/assets/faces/*`.
- Produces: Screens 1–3 (`FleetHub`, `MachineModal`, `TaskList`, `QuickDispatch`) and reusable primitives (`Icon`, `Face`) conforming strictly to Section 8 of the design spec (`frontend-design` two-pass visual plan).

- [ ] **Step 1: Implement `tokens.css` and `mobile.css`**

- Inherit exact `luxebots` dark/light tokens (`--bg: #161513`, `--surface: #242320`, `--fg: #f7f3eb`, `--accent: #ffcb47`, `--success: #6fce8f`, `--paper: #fff2c6`, `--paper-ink: #2b2206`, `[data-theme=light]`, `Be Vietnam Pro` + `JetBrains Mono`, zero violet).
- Add mobile layout primitives: `height: 100dvh`, `env(safe-area-inset-top/bottom)`, `--touch-min: 44px`, `16px` input font-size (no iOS Safari zoom), bottom-anchored thumb dock, yellow folded-corner paper slip styling (`.slip-paper` with folded corner triangle), single-column vertical diff styling (`.vdiff`), `prefers-reduced-motion: reduce` overrides.

- [ ] **Step 2: Implement `Icon.tsx`, `Face.tsx`, `FleetHub.tsx`, `MachineModal.tsx`, `TaskList.tsx`, and `QuickDispatch.tsx`**

- `Icon.tsx`: CSS mask icon pointing to `/assets/icons/<name>.svg` (matching `ui/src/components/Icon.tsx`, never Unicode/emoji).
- `Face.tsx`: agent avatar pointing to `/assets/faces/` with status dot (`run` green, `need` gold, `off` hollow).
- `FleetHub.tsx`:
  - Compact 52px header with `/assets/icon.svg` mark, `luxebots` title, theme toggle, Refresh button, Add machine `+` button.
  - Conditional **yellow paper strip** at top ONLY when `snapshot.total_waiting > 0` (no fake stat tiles); tapping jumps straight to the top urgent project.
  - Machine sections -> grouped project rows separated by hairline rules (`--border`), each row showing project tint square (`initials` + `tints`), `repoName`, gold waiting badge (`waiting > 0`), green running count (`running > 0`).
  - Offline machines dimmed with actionable retry/edit action; empty state invites adding the first computer.
  - Bottom-anchored gold **New task** CTA.
- `MachineModal.tsx`: bottom sheet to add/edit/remove a machine — URL input (`16px`, auto-prefixes `https://`), optional nickname (auto-filled from `StatusBody.host` via live probe), inline error alert on failure.
- `TaskList.tsx`: back to Fleet, machine/project header, `groupChats()` sections (`Needs you`, `Working`, `Today`, `Yesterday`, `Earlier`) with sentence-case labels, `Face` + status dot, title, subtitle, relative time; bottom-anchored gold **New task** button pre-filled with this `(machine, repo)`.
- `QuickDispatch.tsx`: bottom sheet / screen with 1-tap Machine+Project selector, segmented tap chips for `One agent` / `Whole team` (explaining when `flows` is off), `Own copy` / `In folder` (disabled when `!copies`), `Model` & `Effort` selects (from `SettingsStatus`, persisted via `DispatchDefaults`), `16px` auto-growing prompt textarea, image attachment button (`MAX_IMAGES`, `MAX_IMAGE_BYTES`), and gold **Send** button.

- [ ] **Step 3: Typecheck and lint `mobile/`**

Run: `cd mobile && npx tsc --noEmit && cd .. && npm run lint`
Expected: PASS (zero errors).

---

### Task 8: Live Chat, Vertical Diff, Yellow Slip Sheet & App Wiring

**Files:**
- Create: `mobile/src/components/VerticalDiff.tsx`
- Create: `mobile/src/components/SlipSheet.tsx`
- Create: `mobile/src/components/Composer.tsx`
- Create: `mobile/src/components/ChatView.tsx`
- Create: `mobile/src/App.tsx`
- Create: `mobile/src/main.tsx`

**Interfaces:**
- Consumes: `ProjectSession`, `SessionState` (`mobile/src/session.ts`), `MachineStore` (`mobile/src/machines.ts`), `DirectTransport` (`mobile/src/transport.ts`), `pollFleet`, `FleetSnapshot` (`mobile/src/fleet.ts`), `parseHash`, `formatHash` (`mobile/src/nav.ts`), `DispatchDefaults`, `REJECT_PRESETS`, `newMobileChatId`, `buildDispatchPayload` (`mobile/src/dispatch.ts`), plus pure `ui/src/` modules (`feed.ts`, `blocks.ts`, `md.ts`, `slips.ts`, `stage.ts`, `fmt.ts`, `changes.ts`, `chats.ts`).
- Produces: Complete runnable mobile PWA built into `mobile/dist/`.

- [ ] **Step 1: Implement `VerticalDiff.tsx` and `SlipSheet.tsx`**

- `VerticalDiff.tsx`: takes `files` (`ChangeFile[]`) + `loadDiff(file)` callback; renders horizontal scrollable file pill tabs (`filename +a -d`) and a dark code surface showing unified vertical diff hunks (`@@`, `+` green `--add-bg`, `-` red `--del-bg`, context lines) with horizontal scroll ONLY inside code lines (`overflow-x: auto`).
- `SlipSheet.tsx`: full-height bottom sheet styled as the yellow folded-paper slip (`--paper`, dark `--paper-ink`):
  - **`change` slip (`One agent`):** file list, checks badges (`checkText`), held reasons, embedded `VerticalDiff`, copy destination chips (`In folder` / `Open PR` / `Mix` via `waysOf`), Approve & Reject.
  - **`gate` slip (`Whole team`):** readable title (`slipTitle`), plan tasks / spec criteria, 1-tap radio option pills for `SpecData.questions` when present (updating `output` answers without raw JSON editing), QA screenshots loaded via `transport.blob()` into object URLs (revoked on unmount), Approve & Reject.
  - **`tool` slip:** tool/command summary, Approve once, Approve for this chat (`scope: "chat"`), Deny.
  - **Reject flow:** tapping **Reject** reveals `REJECT_PRESETS` 1-tap chips plus an optional `16px` custom reason input; refuses double-submit while pending and renders server refusals (`400`/`409`) inline on the slip (`role="alert"`).

- [ ] **Step 2: Implement `Composer.tsx` and `ChatView.tsx`**

- `Composer.tsx`: thumb-anchored bottom bar tracking `visualViewport` height so it stays docked above the mobile keyboard; `16px` auto-growing textarea, image picker with thumbnail strip (`MAX_IMAGES` = 5, `MAX_IMAGE_BYTES` = 5 MB), gold **Send** button (steers immediately when running, or optional queue toggle), **Stop** button when running, and queued follow-up strip with take/cancel and resume (`/api/queue/next`).
- `ChatView.tsx`:
  - Compact top header: back to `TaskList`, chat title, subtitle (one agent / whole team + copy branch if any), Diff button when `session.change` is open, Stop button while running, connection pill when `reconnecting` (tap to reconnect immediately).
  - Feature stage bar (`Way`: Requirements -> Plan -> Code -> Test -> Ship via `stageOf`) when chat owns a feature.
  - Compact 1-tap recovery strip (`Retry`, `Fix`, `Cancel` with confirm) when feature state is `halted`, `ship_failed`, or `waiting_merge` with failed checks/conflicts.
  - Live transcript rendered from `chatView()` (`ui/src/feed.ts`) + `entries()` (`ui/src/blocks.ts`) + `md.ts` markdown renderer, with collapsible tool-step summaries (`> N steps`) and active subagent chips (with 1-tap Stop subagent via `/api/agents/stop`).
  - Pinned compact yellow slip dock above `Composer` whenever a slip waits in this chat (tapping opens `SlipSheet`).

- [ ] **Step 3: Implement `App.tsx` and `main.tsx`**

- `App.tsx`: wires `MachineStore`, `DirectTransport` map, `hashchange` listener via `parseHash`/`formatHash`, `Fleet` polling (`10s` interval paused on `document.hidden`, immediate refresh on visible), active `ProjectSession` lifecycle (closed cleanly on route change), dark/light theme persistence (`localStorage["theme-pick"]`), and `#pair=` Phase 2 placeholder notice.
- `main.tsx`: mounts `<App />`, applies initial theme, registers `/sw.js` when `'serviceWorker' in navigator` on secure context.

- [ ] **Step 4: Run full mobile build, typecheck, and lint**

Run: `cd mobile && npm run build && cd .. && npm run check && npm run lint`
Expected: PASS (`mobile/dist/` built cleanly with `assets/` copied from `ui/public/assets/`, zero Monaco or Three.js chunks in `mobile/dist/`).

---

### Task 9: Documentation Updates & Full Verification Gate

**Files:**
- Modify: `CLAUDE.md` (add `mobile/` summary, update `core/settings.ts` & `ui/http.ts` notes)
- Modify: `docs/architecture/core.md` (note `RemoteGate` / `Settings.remote` and `mobile/` extension)
- Modify: `docs/architecture/web-ui.md` (add Mobile access card under Connections and short section pointing to `mobile/`)
- Modify: `docs/guide.html` (document Mobile access card & mobile remote usage in plain user terms)

**Interfaces:**
- Consumes: all code and tests from Tasks 1–8.
- Produces: up-to-date English documentation per `docs/standards.md` Section 8 & Section 12, and verified green check output across the entire repo.

- [ ] **Step 1: Update `CLAUDE.md`, `docs/architecture/core.md`, `docs/architecture/web-ui.md`, and `docs/guide.html`**

Keep all additions concise, factual, dated `(2026-12-31, ...)` per `docs/standards.md`, and strictly in English.

- [ ] **Step 2: Run every verification check required by `docs/standards.md`**

Run:
```bash
npm run check
npm run lint
npm test
cd ui && npm run build && cd ..
cd mobile && npm run build && cd ..
```
Expected:
- `npm run check`: exit 0
- `npm run lint`: exit 0
- `npm test`: exit 0 (all backend, `tests/ui/`, `tests/mobile/`, `tests/layers.test.ts`, and `tests/diagrams.test.ts` pass)
- `ui` build: exit 0 (`ui/dist/` built)
- `mobile` build: exit 0 (`mobile/dist/` built, bundle contains no Monaco or Three.js)

- [ ] **Step 3: Report ready for human review and commit**

Verify `git status` shows no stray files, secrets, or `mobile/dist`/`mobile/node_modules` tracked. Leave `git commit` to the repo owner per `CLAUDE.md`.
